package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

type ConnectRequest struct {
	Host       string `json:"host"`
	Port       int    `json:"port"`
	User       string `json:"user"`
	AuthType   string `json:"authType"` // "pem" | "password"
	PemContent string `json:"pemContent"`
	Passphrase string `json:"passphrase"`
	Password   string `json:"password"`
	Cols       int    `json:"cols"`
	Rows       int    `json:"rows"`
}

type SSHSession struct {
	ID         string
	Host       string
	Port       int
	User       string
	client     *ssh.Client
	session    *ssh.Session
	stdin      io.WriteCloser
	stdout     io.Reader
	stderr     io.Reader
	sftpClient *sftp.Client
	sftpMu     sync.Mutex

	mu     sync.Mutex
	cols   int
	rows   int
	closed bool
	done   chan struct{}
}

func (s *SSHSession) GetSFTP() (*sftp.Client, error) {
	s.sftpMu.Lock()
	defer s.sftpMu.Unlock()
	if s.sftpClient != nil {
		return s.sftpClient, nil
	}
	c, err := sftp.NewClient(s.client)
	if err != nil {
		return nil, err
	}
	s.sftpClient = c
	return c, nil
}

func (s *SSHSession) Resize(cols, rows int) error {
	if cols < 20 {
		cols = 80
	}
	if rows < 5 {
		rows = 24
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return errors.New("session closed")
	}
	s.cols = cols
	s.rows = rows
	return s.session.WindowChange(rows, cols)
}

func (s *SSHSession) Unfreeze() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	cols := s.cols
	rows := s.rows
	s.mu.Unlock()

	// 1. Send XON (\x11) in case anything enabled software flow control
	_, _ = s.stdin.Write([]byte{0x11})

	// 2. Force SIGWINCH redraw on remote TUI (e.g. Antigravity CLI, tmux, vim)
	if cols > 20 && rows > 5 {
		_ = s.session.WindowChange(rows, cols-1)
		time.Sleep(60 * time.Millisecond)
		_ = s.session.WindowChange(rows, cols)
	}
}

func (s *SSHSession) Close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	close(s.done)
	s.mu.Unlock()

	s.sftpMu.Lock()
	if s.sftpClient != nil {
		_ = s.sftpClient.Close()
		s.sftpClient = nil
	}
	s.sftpMu.Unlock()

	if s.stdin != nil {
		_ = s.stdin.Close()
	}
	if s.session != nil {
		_ = s.session.Close()
	}
	if s.client != nil {
		_ = s.client.Close()
	}
}

type SSHManager struct {
	mu       sync.RWMutex
	sessions map[string]*SSHSession
}

func NewSSHManager() *SSHManager {
	return &SSHManager{
		sessions: make(map[string]*SSHSession),
	}
}

func (m *SSHManager) Add(s *SSHSession) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.sessions[s.ID] = s
}

func (m *SSHManager) Get(id string) (*SSHSession, bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	s, ok := m.sessions[id]
	return s, ok
}

func (m *SSHManager) Remove(id string) {
	m.mu.Lock()
	s, ok := m.sessions[id]
	delete(m.sessions, id)
	m.mu.Unlock()
	if ok && s != nil {
		s.Close()
	}
}

func (m *SSHManager) Count() int {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return len(m.sessions)
}

func (m *SSHManager) CloseAll() {
	m.mu.Lock()
	all := make([]*SSHSession, 0, len(m.sessions))
	for id, s := range m.sessions {
		all = append(all, s)
		delete(m.sessions, id)
	}
	m.mu.Unlock()
	for _, s := range all {
		s.Close()
	}
}

func handleConnect(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "仅支持 POST"})
		return
	}

	var req ConnectRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 2*1024*1024)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求参数解析失败: " + err.Error()})
		return
	}

	req.Host = strings.TrimSpace(req.Host)
	req.User = strings.TrimSpace(req.User)
	if req.Host == "" || req.User == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "主机地址和用户名不能为空"})
		return
	}
	if req.Port <= 0 || req.Port > 65535 {
		req.Port = 22
	}
	if req.Cols <= 0 {
		req.Cols = 120
	}
	if req.Rows <= 0 {
		req.Rows = 36
	}

	var authMethods []ssh.AuthMethod
	switch req.AuthType {
	case "pem":
		pemBytes := []byte(strings.TrimSpace(req.PemContent))
		if len(pemBytes) == 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请上传或粘贴 .pem 私钥文件"})
			return
		}
		var signer ssh.Signer
		var err error
		if req.Passphrase != "" {
			signer, err = ssh.ParsePrivateKeyWithPassphrase(pemBytes, []byte(req.Passphrase))
		} else {
			signer, err = ssh.ParsePrivateKey(pemBytes)
		}
		if err != nil {
			msg := "私钥解析失败: " + err.Error()
			if strings.Contains(strings.ToLower(err.Error()), "passphrase") {
				msg = "该私钥已加密，请在“私钥口令”框中输入密码后重试"
			}
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": msg})
			return
		}
		authMethods = append(authMethods, ssh.PublicKeys(signer))

	case "password":
		if req.Password == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请输入登录密码"})
			return
		}
		pwd := req.Password
		authMethods = append(authMethods,
			ssh.Password(pwd),
			ssh.KeyboardInteractive(func(user, instruction string, questions []string, echos []bool) ([]string, error) {
				answers := make([]string, len(questions))
				for i := range questions {
					answers[i] = pwd
				}
				return answers, nil
			}),
		)
	default:
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "不支持的认证方式"})
		return
	}

	sshCfg := &ssh.ClientConfig{
		User:            req.User,
		Auth:            authMethods,
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         20 * time.Second,
	}

	addr := net.JoinHostPort(req.Host, strconv.Itoa(req.Port))
	dialer := &net.Dialer{
		Timeout:   20 * time.Second,
		KeepAlive: 15 * time.Second,
	}
	rawConn, err := dialer.Dial("tcp", addr)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"error": fmt.Sprintf("无法连接到 %s: %v（请检查 IP、端口和 AWS 安全组）", addr, err),
		})
		return
	}
	if tcpConn, ok := rawConn.(*net.TCPConn); ok {
		_ = tcpConn.SetNoDelay(true)
		_ = tcpConn.SetKeepAlive(true)
		_ = tcpConn.SetKeepAlivePeriod(15 * time.Second)
	}

	c, chans, reqs, err := ssh.NewClientConn(rawConn, addr, sshCfg)
	if err != nil {
		_ = rawConn.Close()
		writeJSON(w, http.StatusUnauthorized, map[string]any{
			"error": friendlySSHError(err),
		})
		return
	}
	client := ssh.NewClient(c, chans, reqs)

	sess, err := client.NewSession()
	if err != nil {
		_ = client.Close()
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "创建 SSH 会话失败: " + err.Error()})
		return
	}

	// Anti-freeze PTY settings: disable XON/XOFF flow control so Ctrl+S or TUI bursts never lock the terminal
	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
		ssh.IXON:          0,
		ssh.IXOFF:         0,
	}
	if err := sess.RequestPty("xterm-256color", req.Rows, req.Cols, modes); err != nil {
		_ = sess.Close()
		_ = client.Close()
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "申请 PTY 终端失败: " + err.Error()})
		return
	}

	// Hint remote shells & modern CLIs (Antigravity CLI, etc.) for truecolor and UTF-8
	_ = sess.Setenv("COLORTERM", "truecolor")
	_ = sess.Setenv("LANG", "en_US.UTF-8")

	stdin, err := sess.StdinPipe()
	if err != nil {
		_ = sess.Close()
		_ = client.Close()
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "获取输入通道失败: " + err.Error()})
		return
	}
	stdout, err := sess.StdoutPipe()
	if err != nil {
		_ = sess.Close()
		_ = client.Close()
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "获取输出通道失败: " + err.Error()})
		return
	}
	stderr, err := sess.StderrPipe()
	if err != nil {
		_ = sess.Close()
		_ = client.Close()
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "获取错误通道失败: " + err.Error()})
		return
	}

	if err := sess.Shell(); err != nil {
		_ = sess.Close()
		_ = client.Close()
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "启动远程 Shell 失败: " + err.Error()})
		return
	}

	sid := randomHex(12)
	sObj := &SSHSession{
		ID:      sid,
		Host:    req.Host,
		Port:    req.Port,
		User:    req.User,
		client:  client,
		session: sess,
		stdin:   stdin,
		stdout:  stdout,
		stderr:  stderr,
		cols:    req.Cols,
		rows:    req.Rows,
		done:    make(chan struct{}),
	}
	manager.Add(sObj)

	writeJSON(w, http.StatusOK, map[string]any{
		"sessionId": sid,
		"host":      req.Host,
		"port":      req.Port,
		"user":      req.User,
	})
}

func handleDisconnect(w http.ResponseWriter, r *http.Request) {
	sid := r.URL.Query().Get("sessionId")
	if sid != "" {
		manager.Remove(sid)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

var wsUpgrader = websocket.Upgrader{
	ReadBufferSize:  32 * 1024,
	WriteBufferSize: 64 * 1024,
	CheckOrigin: func(r *http.Request) bool {
		return true
	},
}

type wsControlMsg struct {
	Type string `json:"type"`
	Cols int    `json:"cols,omitempty"`
	Rows int    `json:"rows,omitempty"`
}

func handleTerminalWS(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("token") != appToken {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	sid := r.URL.Query().Get("sessionId")
	sObj, ok := manager.Get(sid)
	if !ok {
		http.Error(w, "session not found", http.StatusNotFound)
		return
	}

	ws, err := wsUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer func() {
		_ = ws.Close()
		manager.Remove(sid)
	}()

	var wsWriteMu sync.Mutex
	writeWS := func(msgType int, payload []byte) error {
		wsWriteMu.Lock()
		defer wsWriteMu.Unlock()
		_ = ws.SetWriteDeadline(time.Now().Add(15 * time.Second))
		return ws.WriteMessage(msgType, payload)
	}
	writeWSJSON := func(v any) error {
		b, _ := json.Marshal(v)
		return writeWS(websocket.TextMessage, b)
	}

	// Stream reader -> coalesced batch channel (prevents UI freeze during heavy TUI bursts)
	outCh := make(chan []byte, 256)
	readStream := func(rd io.Reader) {
		buf := make([]byte, 16*1024)
		for {
			n, err := rd.Read(buf)
			if n > 0 {
				chunk := make([]byte, n)
				copy(chunk, buf[:n])
				select {
				case outCh <- chunk:
				case <-sObj.done:
					return
				}
			}
			if err != nil {
				return
			}
		}
	}

	var readerWG sync.WaitGroup
	readerWG.Add(2)
	go func() {
		defer readerWG.Done()
		readStream(sObj.stdout)
	}()
	go func() {
		defer readerWG.Done()
		readStream(sObj.stderr)
	}()
	go func() {
		readerWG.Wait()
		close(outCh)
	}()

	// Coalescing writer goroutine: batches fragments over 8ms or 32KB max
	writerDone := make(chan struct{})
	go func() {
		defer close(writerDone)
		var batch bytes.Buffer
		ticker := time.NewTicker(8 * time.Millisecond)
		defer ticker.Stop()

		flush := func() bool {
			if batch.Len() == 0 {
				return true
			}
			data := make([]byte, batch.Len())
			copy(data, batch.Bytes())
			batch.Reset()
			return writeWS(websocket.BinaryMessage, data) == nil
		}

		for {
			select {
			case chunk, open := <-outCh:
				if !open {
					flush()
					_ = writeWSJSON(map[string]any{"type": "status", "state": "closed", "reason": "远程终端会话已结束"})
					return
				}
				batch.Write(chunk)
				if batch.Len() >= 32*1024 {
					if !flush() {
						return
					}
				}
			case <-ticker.C:
				if !flush() {
					return
				}
			case <-sObj.done:
				flush()
				return
			}
		}
	}()

	// SSH KeepAlive + real RTT probe every 15 seconds with timeout & jitter tolerance
	go func() {
		sendProbe := func() (int64, bool) {
			start := time.Now()
			resCh := make(chan error, 1)
			go func() {
				_, _, err := sObj.client.SendRequest("keepalive@openssh.com", true, nil)
				resCh <- err
			}()
			select {
			case err := <-resCh:
				if err != nil {
					return 0, false
				}
				return time.Since(start).Milliseconds(), true
			case <-time.After(12 * time.Second):
				return 0, false
			case <-sObj.done:
				return 0, false
			}
		}

		// Initial RTT probe right after connect
		select {
		case <-time.After(600 * time.Millisecond):
			if ms, ok := sendProbe(); ok {
				_ = writeWSJSON(map[string]any{"type": "rtt", "ms": ms})
			}
		case <-sObj.done:
			return
		}

		consecutiveFails := 0
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				if ms, ok := sendProbe(); ok {
					consecutiveFails = 0
					_ = writeWSJSON(map[string]any{"type": "rtt", "ms": ms})
				} else {
					consecutiveFails++
					if consecutiveFails >= 2 {
						_ = writeWSJSON(map[string]any{"type": "status", "state": "closed", "reason": "SSH 心跳连续超时，连接已断开"})
						sObj.Close()
						return
					}
				}
			case <-sObj.done:
				return
			}
		}
	}()

	// WebSocket read loop -> SSH stdin / control commands
	ws.SetReadLimit(1024 * 1024)
	for {
		msgType, data, err := ws.ReadMessage()
		if err != nil {
			break
		}
		switch msgType {
		case websocket.BinaryMessage:
			if len(data) > 0 {
				if _, err := sObj.stdin.Write(data); err != nil {
					sObj.Close()
					return
				}
			}
		case websocket.TextMessage:
			var ctrl wsControlMsg
			if err := json.Unmarshal(data, &ctrl); err != nil {
				continue
			}
			switch ctrl.Type {
			case "resize":
				_ = sObj.Resize(ctrl.Cols, ctrl.Rows)
			case "unfreeze":
				go sObj.Unfreeze()
			case "input":
				// Fallback if text input is sent
			}
		}
	}

	sObj.Close()
	<-writerDone
}

func friendlySSHError(err error) string {
	s := err.Error()
	low := strings.ToLower(s)
	switch {
	case strings.Contains(low, "unable to authenticate"):
		return "认证失败：请检查用户名（Ubuntu 常用 ubuntu，Amazon Linux 常用 ec2-user）以及 .pem 私钥或密码是否正确"
	case strings.Contains(low, "timeout") || strings.Contains(low, "i/o timeout"):
		return "连接超时：请检查服务器 IP、SSH 端口，以及 AWS 安全组是否放行该端口"
	case strings.Contains(low, "connection refused"):
		return "连接被拒绝：请确认远程 SSH 服务已启动且端口号正确"
	default:
		return "SSH 握手失败: " + s
	}
}
