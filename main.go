package main

import (
	"crypto/rand"
	"embed"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/gorilla/websocket"
)

//go:embed web/*
var webFiles embed.FS

var (
	appToken            string
	manager             = NewSSHManager()
	hasConnectedBrowser atomic.Bool
	activePages         atomic.Int32
	lastPageDetachUnix  atomic.Int64
	unloadRequestedUnix atomic.Int64
)

func main() {
	listenAddr := flag.String("addr", "127.0.0.1:0", "监听地址 (例如 127.0.0.1:0 自动选端口, 或 0.0.0.0:8888 对外提供服务)")
	noOpen := flag.Bool("no-open", false, "启动后不自动打开浏览器")
	keepAlive := flag.Bool("keep-alive", false, "关闭浏览器标签页后仍保持后台常驻（服务端部署时建议开启）")
	customToken := flag.String("token", "", "自定义访问令牌 (留空则自动随机生成)")
	flag.Parse()

	if strings.TrimSpace(*customToken) != "" {
		appToken = strings.TrimSpace(*customToken)
	} else {
		appToken = randomHex(16)
	}

	ln, err := net.Listen("tcp", *listenAddr)
	if err != nil {
		log.Fatalf("监听地址 %s 失败: %v", *listenAddr, err)
	}
	actualAddr := ln.Addr().String()
	displayHost := actualAddr
	if strings.HasPrefix(displayHost, "0.0.0.0:") {
		displayHost = "127.0.0.1:" + strings.TrimPrefix(displayHost, "0.0.0.0:")
	} else if strings.HasPrefix(displayHost, "[::]:") {
		displayHost = "127.0.0.1:" + strings.TrimPrefix(displayHost, "[::]:")
	}
	accessURL := fmt.Sprintf("http://%s/?token=%s", displayHost, appToken)

	mux := http.NewServeMux()

	webSub, err := fs.Sub(webFiles, "web")
	if err != nil {
		log.Fatalf("加载内嵌前端资源失败: %v", err)
	}
	fileServer := http.FileServer(http.FS(webSub))

	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 15 * time.Second,
	}

	shutdownNow := func() {
		manager.CloseAll()
		_ = srv.Close()
		os.Exit(0)
	}

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" || r.URL.Path == "/index.html" {
			w.Header().Set("Cache-Control", "no-store")
		}
		fileServer.ServeHTTP(w, r)
	})

	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":            true,
			"version":       "2.3.0",
			"os":            runtime.GOOS,
			"arch":          runtime.GOARCH,
			"activePages":   activePages.Load(),
			"activeSession": manager.Count(),
		})
	})

	// WebSocket-based page lifecycle channel: immune to browser background tab timer throttling & sleep.
	mux.HandleFunc("/ws/lifecycle", handleLifecycleWS)

	mux.HandleFunc("/api/heartbeat", requireToken(func(w http.ResponseWriter, r *http.Request) {
		hasConnectedBrowser.Store(true)
		unloadRequestedUnix.Store(0)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	}))

	mux.HandleFunc("/api/page-unload", requireToken(func(w http.ResponseWriter, r *http.Request) {
		unloadRequestedUnix.Store(time.Now().Unix())
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	}))

	mux.HandleFunc("/api/shutdown", requireToken(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		go func() {
			time.Sleep(120 * time.Millisecond)
			shutdownNow()
		}()
	}))

	mux.HandleFunc("/api/connect", requireToken(handleConnect))
	mux.HandleFunc("/api/disconnect", requireToken(handleDisconnect))
	mux.HandleFunc("/ws/terminal", handleTerminalWS)

	mux.HandleFunc("/api/sftp/list", requireToken(handleSFTPList))
	mux.HandleFunc("/api/sftp/upload", requireToken(handleSFTPUpload))
	mux.HandleFunc("/api/sftp/download", requireToken(handleSFTPDownload))

	fmt.Println("============================================================")
	fmt.Println("  Pocket SSH v2.3 — 多 VPS 同屏 + 截图标注 + 稳定不断连防误杀")
	fmt.Println("  访问地址:", accessURL)
	fmt.Println("  安全提示: 私钥与密码仅驻留内存，退出后自动销毁")
	fmt.Println("============================================================")

	if !*noOpen {
		go func() {
			time.Sleep(200 * time.Millisecond)
			openBrowser(accessURL)
		}()
	}

	// Safe auto-exit watchdog:
	// - NEVER exits while any browser tab (/ws/lifecycle) or SSH session is still active (even if background tab timers are throttled!).
	// - Only exits after all tabs have closed AND no SSH sessions remain.
	if !*keepAlive && !*noOpen {
		go func() {
			ticker := time.NewTicker(3 * time.Second)
			defer ticker.Stop()
			for range ticker.C {
				if !hasConnectedBrowser.Load() {
					continue
				}
				if activePages.Load() > 0 || manager.Count() > 0 {
					continue
				}
				now := time.Now().Unix()
				unloadAt := unloadRequestedUnix.Load()
				detachAt := lastPageDetachUnix.Load()

				// Browser tab explicitly closed (beforeunload fired) and did not refresh within 12s
				if unloadAt > 0 && now-unloadAt >= 12 {
					shutdownNow()
				}
				// Fallback if browser crashed without beforeunload: wait 5 minutes so OS sleep/wake never kills the backend
				if detachAt > 0 && now-detachAt >= 300 {
					shutdownNow()
				}
			}
		}()
	}

	go func() {
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
		<-sigCh
		fmt.Println("\n正在安全关闭所有 SSH 会话并退出...")
		shutdownNow()
	}()

	if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
		log.Fatalf("服务异常退出: %v", err)
	}
}

func handleLifecycleWS(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("token") != appToken {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	ws, err := wsUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	hasConnectedBrowser.Store(true)
	unloadRequestedUnix.Store(0)
	activePages.Add(1)

	defer func() {
		_ = ws.Close()
		if activePages.Add(-1) <= 0 {
			lastPageDetachUnix.Store(time.Now().Unix())
		}
	}()

	ws.SetReadLimit(4096)
	_ = ws.SetReadDeadline(time.Now().Add(90 * time.Second))
	ws.SetPongHandler(func(string) error {
		_ = ws.SetReadDeadline(time.Now().Add(90 * time.Second))
		return nil
	})

	done := make(chan struct{})
	go func() {
		ticker := time.NewTicker(25 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				_ = ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
				if err := ws.WriteMessage(websocket.PingMessage, nil); err != nil {
					return
				}
			case <-done:
				return
			}
		}
	}()

	for {
		if _, _, err := ws.ReadMessage(); err != nil {
			break
		}
		_ = ws.SetReadDeadline(time.Now().Add(90 * time.Second))
	}
	close(done)
}

func requireToken(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tok := r.Header.Get("X-App-Token")
		if tok == "" {
			tok = r.URL.Query().Get("token")
		}
		if tok != appToken {
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"error": "访问令牌无效，请从启动链接重新打开页面",
			})
			return
		}
		next(w, r)
	}
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func randomHex(nBytes int) string {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

func openBrowser(url string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "darwin":
		cmd = exec.Command("open", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	_ = cmd.Start()
}
