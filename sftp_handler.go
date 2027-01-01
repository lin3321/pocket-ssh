package main

import (
	"fmt"
	"io"
	"net/http"
	"path"
	"sort"
	"strings"

	"github.com/pkg/sftp"
)

type SFTPEntry struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	IsDir   bool   `json:"isDir"`
	Size    int64  `json:"size"`
	ModTime string `json:"modTime"`
}

func resolveRemotePath(client *sftp.Client, rawPath string, defaultSubdir string) string {
	p := strings.TrimSpace(rawPath)
	wd, err := client.Getwd()
	if err != nil || wd == "" {
		wd = "/tmp"
	}

	if p == "" {
		if defaultSubdir != "" {
			return path.Join(wd, defaultSubdir)
		}
		return wd
	}
	if p == "~" {
		return wd
	}
	if strings.HasPrefix(p, "~/") {
		return path.Join(wd, strings.TrimPrefix(p, "~/"))
	}
	return path.Clean(p)
}

func handleSFTPList(w http.ResponseWriter, r *http.Request) {
	sid := r.URL.Query().Get("sessionId")
	sObj, ok := manager.Get(sid)
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "SSH 会话不存在或已断开"})
		return
	}

	client, err := sObj.GetSFTP()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "初始化 SFTP 失败: " + err.Error()})
		return
	}

	targetPath := resolveRemotePath(client, r.URL.Query().Get("path"), "")

	infos, err := client.ReadDir(targetPath)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "读取目录失败: " + err.Error()})
		return
	}

	entries := make([]SFTPEntry, 0, len(infos))
	for _, info := range infos {
		entries = append(entries, SFTPEntry{
			Name:    info.Name(),
			Path:    path.Join(targetPath, info.Name()),
			IsDir:   info.IsDir(),
			Size:    info.Size(),
			ModTime: info.ModTime().Format("2006-01-02 15:04"),
		})
	}
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"cwd":     targetPath,
		"parent":  path.Dir(targetPath),
		"entries": entries,
	})
}

func handleSFTPUpload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "仅支持 POST"})
		return
	}
	sid := r.URL.Query().Get("sessionId")
	sObj, ok := manager.Get(sid)
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "SSH 会话不存在或已断开"})
		return
	}

	if err := r.ParseMultipartForm(32 << 20); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "解析上传表单失败: " + err.Error()})
		return
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()

	file, header, err := r.FormFile("file")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "未收到上传文件: " + err.Error()})
		return
	}
	defer file.Close()

	client, err := sObj.GetSFTP()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "初始化 SFTP 失败: " + err.Error()})
		return
	}

	dir := resolveRemotePath(client, r.URL.Query().Get("path"), "uploads")
	if err := client.MkdirAll(dir); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "创建远程目录失败: " + err.Error()})
		return
	}

	safeName := path.Base(strings.ReplaceAll(header.Filename, "\\", "/"))
	if safeName == "" || safeName == "." || safeName == "/" {
		safeName = "upload.bin"
	}
	remoteFile := path.Join(dir, safeName)

	dst, err := client.Create(remoteFile)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "创建远程文件失败: " + err.Error()})
		return
	}
	defer dst.Close()

	written, err := io.Copy(dst, file)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "写入远程文件失败: " + err.Error()})
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"remotePath": remoteFile,
		"fileName":   safeName,
		"dir":        dir,
		"size":       written,
	})
}

func handleSFTPDownload(w http.ResponseWriter, r *http.Request) {
	sid := r.URL.Query().Get("sessionId")
	sObj, ok := manager.Get(sid)
	if !ok {
		http.Error(w, "session not found", http.StatusNotFound)
		return
	}
	remotePath := strings.TrimSpace(r.URL.Query().Get("path"))
	if remotePath == "" {
		http.Error(w, "missing path", http.StatusBadRequest)
		return
	}

	client, err := sObj.GetSFTP()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	src, err := client.Open(remotePath)
	if err != nil {
		http.Error(w, "打开远程文件失败: "+err.Error(), http.StatusBadRequest)
		return
	}
	defer src.Close()

	filename := path.Base(remotePath)
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
	w.Header().Set("Content-Type", "application/octet-stream")
	_, _ = io.Copy(w, src)
}
