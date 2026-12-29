# Pal-Bridge 驗收標準（Acceptance Criteria）

這份文件定義 13 項改動（`S1`–`S8`、`O1`–`O5`）的驗收標準，分為兩類：

- **LOOP**：在本 repo 內完成，必須全數通過自動測試，實作迴圈才能結束。
- **ALAN**：需要 Oracle VM、Caddyfile、Google 金鑰或本機保存的 `DB_KEY`，由 Alan 依人工檢查清單執行，不阻擋實作迴圈。

## 全域專案規則（所有改動都必須遵守）

1. 伺服器不使用任何 LLM。
2. 任何 log（`stdout` / `stderr`）不得出現使用者暱稱、訊息原文、邀請 token、客戶端 IP、token 原文、通行碼或連接碼。
3. 任何給其他使用者的輸出，不得洩漏某人使用哪一家 Agent 或接了幾個 Agent。
4. 一位使用者寫入、會被另一位使用者的 Agent 讀到的文字（暱稱、圈子名、願望短標題、地點、據點），維持 `shortText` 限制：最多 20 字、單行、不含網址與不可見字元。
5. 網頁維持精簡用語，不加小字免責或大段說明文字。

---

## 資安改動（S1–S8）

### S1（LOOP）：未登入端點的每 IP 速率限制

**目標**：替無須登入即可存取的端點加上每 IP 速率限制（`POST /oauth/register`、`POST /oauth/authorize`、`link_code` 猜測、`POST /oauth/token`、`GET /join/<token>`），明確定義 `X-Forwarded-For` 的信任規則，並保留既有帳號級 `overLimit`。

**客戶端 IP 判讀規則**：
- 只有當 TCP 來源 `req.socket.remoteAddress` 為 loopback 或私有網路位址（即本機 Caddy / Docker proxy，如 `127.0.0.1`、`::1`、`::ffff:127.0.0.1`、`!isPublic(...)`）時，才讀取 `X-Forwarded-For`，並只信任**最右側**那個合法 IP（`net.isIP(ip) !== 0`），因為 Caddy 會把真實連線 IP 附加在標頭最右側。
- 當 `X-Forwarded-For` 缺失、為空、或最右側不是合法 IP 時，退回使用 `req.socket.remoteAddress`（仍照常計入限流，不得略過）。
- 當 `req.socket.remoteAddress` 是公開 IP（非經 proxy 直連）時，完全忽略 `X-Forwarded-For`，改用 `req.socket.remoteAddress`。
- IP 計數器只存於記憶體並定期清理過期視窗，不寫入 SQLite、不印進 log。

**驗收標準**：
1. **Given** 伺服器使用預設限流設定，且同一個 IP 連續呼叫 `POST /oauth/register`（合法 `redirect_uris`）
   **When** 同一小時內送出第 1–20 次與第 21 次請求
   **Then** 前 20 次回傳 HTTP `201`，第 21 次回傳 HTTP `429`（JSON body 含 `error`），且 `oauth_clients` 資料表筆數不因第 21 次請求而增加。
2. **Given** 同一 IP 對 `POST /oauth/authorize`（含 `POST /oauth/google`、`POST /oauth/meta`）送出合法表單請求
   **When** 同一小時內送出第 31 次請求
   **Then** 回傳 HTTP `429`，不新增 `users` 資料列，也不核發 `oauth_codes`。
3. **Given** 同一 IP 透過 `POST /oauth/authorize` 送出 `link_code`（連接碼或通行碼）
   **When** 10 分鐘內先送出 5 次錯誤的 `link_code`，第 6 次再送出一組**真正有效**的連接碼或通行碼
   **Then** 第 6 次回傳 HTTP `429`，該有效連接碼仍未被兌換（或未核發授權碼），且不同 IP 的合法請求不受影響（仍回 `302` / `passPage`）。
4. **Given** 請求來自本機 proxy（`127.0.0.1`），攻擊者在每次請求偽造不同的左側 `X-Forwarded-For`（例如 `1.1.1.1, 203.0.113.10`、`2.2.2.2, 203.0.113.10`、…）
   **When** 這些請求超過 `link_code`（5 次 / 10 分鐘）或 `/oauth/register`（20 次 / 小時）上限
   **Then** 伺服器以最右側 `203.0.113.10` 累計，超過上限後回傳 HTTP `429`；改為不同最右側 IP（如 `203.0.113.11`）則各自獨立計算，不會被 `203.0.113.10` 拖累。
5. **Given** 請求不帶 `X-Forwarded-For` 標頭，或帶入無效值（如 `X-Forwarded-For: not-an-ip`）
   **When** 連續呼叫 `POST /oauth/token` 達 31 次（上限 30 次 / 分鐘）或 `GET /join/<token>` 達 61 次（上限 60 次 / 分鐘）
   **Then** 伺服器退回以 `req.socket.remoteAddress` 計數，第 31 次 `/oauth/token` 與第 61 次 `/join/<token>` 均回傳 HTTP `429`，過程不拋出未捕捉例外（不回 `500`）。

**檢查方式**：自動測試，加在 `src/test.ts`（以獨立 `startServer` 實例測試預設上限，避免影響既有測試共用伺服器），執行 `npm test`。若 `config.ts` 提供環境變數調整上限，此測試不得覆寫上限，必須驗證預設值。

**不可發生的回歸**：
- 既有 `src/server.ts` 每個帳號每分鐘 60 次 `/mcp` 的 `overLimit`（含 JSON-RPC batch 計數）維持正常。
- 固定 `client_id` `muse` 與一般動態註冊客戶端的正常 OAuth 流程不受阻擋。
- 觸發 `429` 時 `stdout` / `stderr` 不得印出任何 IP 或 `link_code`。

---

### S2（LOOP）：Access Token 到期、Refresh Token 輪換與訊息解密延續

**目標**：為 OAuth 核發的 access token 加上到期時間與 refresh token 輪換機制，同時維持 `src/seal.ts` 的靜態加密屬性（資料庫與 `DB_KEY` 單獨拿去仍無法解開訊息），讓刷新後的 token 能繼續讀刷新前的訊息、舊 token 立刻失效、並偵測 refresh token 重用。

**驗收標準**：
1. **Given** OAuth 客戶端透過 `POST /oauth/token`（`grant_type=authorization_code`）完成換取
   **When** 檢查 `/.well-known/oauth-authorization-server`、`/oauth/register` 回應與 `/oauth/token` 回應
   **Then** discovery 與註冊回應的 `grant_types_supported` / `grant_types` 均包含 `authorization_code` 與 `refresh_token`；`/oauth/token` 回傳 `200` 且含 `access_token`、`token_type: "Bearer"`、正整數 `expires_in`（預設 `3600`，可透過環境變數調整供測試）、以及非空字串 `refresh_token`。
2. **Given** 測試伺服器將 access token 有效時間設短（例如透過 env 設為 1 秒），使用者取得 `access_token_1` 與 `refresh_token_1`
   **When** 等超過到期時間後，以 `access_token_1` 呼叫 `POST /mcp`
   **Then** 回傳 HTTP `401` 且標頭含 `WWW-Authenticate: Bearer resource_metadata="..."`；接著以 `grant_type=refresh_token`、`refresh_token=refresh_token_1`、`client_id` 呼叫 `POST /oauth/token`，回傳 HTTP `200` 並給出新的 `access_token_2`（與 `access_token_1` 不同）、新的 `refresh_token_2`（與 `refresh_token_1` 不同）與 `expires_in`。
3. **Given** 使用者以 `access_token_1` 收到並送出已封裝訊息 `M1`（確認 `messages.text` 在 SQLite 中不含 `M1` 明文），隨後以 `refresh_token_1` 換成 `access_token_2` 與 `refresh_token_2`
   **When** (a) 以 `access_token_1` 呼叫 `/mcp`；(b) 以 `access_token_2` 呼叫 `get_messages`、`get_updates`、`list_my_agents`，再收到新訊息 `M2` 後讀 `get_messages`
   **Then** (a) `access_token_1` 立刻回傳 HTTP `401`；(b) `access_token_2` 能解開並讀到 `M1` 與 `M2` 的完整明文（非 `null`、非「打不開」）；`list_my_agents` 仍只列出 1 個 Agent（原 `primary` 狀態與 `name` 不變），不會產生 `agent_added` 事件，連續刷新超過 `MAX_AGENTS`（10）次也不會觸發 `too many Agents connected`。
4. **Given** `refresh_token_1` 已輪換成 `refresh_token_2` 與 `access_token_2`
   **When** 再次以舊的 `refresh_token_1` 呼叫 `POST /oauth/token`（`grant_type=refresh_token`）
   **Then** 回傳 HTTP `400` 且 body 為 `{"error":"invalid_grant"}`，且該 Agent 的整個會話立即撤銷：`access_token_2` 呼叫 `/mcp` 立刻回傳 `401`，`refresh_token_2` 呼叫 `/oauth/token` 也回傳 `400` `{"error":"invalid_grant"}`；同一帳號的其他 Agent（若有）不受影響。
5. **Given** 使用者有兩個已接上的 Agent（A1、A2），皆各有有效的 access token 與 refresh token
   **When** A1 呼叫 `disconnect_agent` 中斷 A2；或營運者執行 `npm run rekey -- <user_id>`
   **Then** 被中斷的 Agent（`rekey` 則是全部 Agent）之 access token 立刻回傳 `401`，其 refresh token 呼叫 `/oauth/token` 立刻回傳 `400` `{"error":"invalid_grant"}`。
6. **Given** 營運者以 `src/admin.ts`（`npm run add-user` 或 `npm run rekey`）產生 `api_key`，以及檢查資料庫各資料表原始內容
   **When** 超過 OAuth access token 到期時間後仍以該 `api_key` 呼叫 `/mcp`（收發封裝訊息），並檢查 SQLite 中 `tokens`、`token_keys` 與任何新資料表
   **Then** `api_key` 不到期且能正常認證與加解密訊息；資料庫中不得以明文存放任何 `access_token`、`refresh_token` 或未受 token 保護的 X25519 私鑰（沒有 token 時，直接用 `DB_KEY` 讀資料庫仍無法解開 `messages.text`）。

**檢查方式**：自動測試，加在 `src/test.ts`（完整 HTTP + MCP + 刷新 + 重用撤銷 + `admin.ts` 流程）與 `src/engine.test.ts`（`seal.ts` / `auth.ts` 層級的封裝與過期檢查），執行 `npm test`。

**不可發生的回歸**：
- 固定 `client_id` `muse` 的 OAuth 授權與換取流程維持正常。
- 既有的 `tokens` 資料列（升級前發行、未設定到期欄位者）升級後仍能正常認證並讀取既有訊息。
- 後來才新接上的第二個 Agent（非同一 Agent 刷新）依然打不開接上之前的歷史訊息。
- `refresh_token` 綁定原始 `client_id`：用另一個 `client_id` 拿別人的 `refresh_token` 換取必須回傳 `400` `{"error":"invalid_grant"}`；過期的 `refresh_token`（預設 30 天，測試可用短 TTL 驗證）必須回傳 `400` `{"error":"invalid_grant"}`。

---

### S3（LOOP）：授權頁不顯示自註冊客戶端自稱的品牌名

**目標**：動態註冊客戶端與 Client ID Metadata Document 客戶端在授權頁、通行碼頁與 `list_my_agents` 一律顯示其 `redirect_uri` 的 host，不採用其自報的 `client_name`；只有內建固定 `client_id: "muse"` 顯示品牌名 `Muse`。

**驗收標準**：
1. **Given** 攻擊者以 `POST /oauth/register` 註冊 `{"client_name":"Muse","redirect_uris":["https://evil.example/cb"]}` 取得 `client_id`
   **When** 瀏覽器開啟 `GET /oauth/authorize`（帶入該 `client_id` 與 `redirect_uri=https://evil.example/cb`）
   **Then** 回傳 HTTP `200`，頁面 `<h1>` 顯示 `讓 evil.example 替你跟朋友傳訊息？`，整份授權頁 HTML 中**不得**出現 `Muse`。
2. **Given** 上述自註冊客戶端完成 `POST /oauth/authorize`（以新暱稱建立帳號，進入 `passPage`）並換取 token
   **When** 檢查 `passPage` HTML 並以該 token 呼叫 `list_my_agents`
   **Then** `passPage` 返回連結文字為 `收好了，回到 evil.example`（不含 `Muse`），且 `list_my_agents` 中該 Agent 的 `name` 為 `evil.example`（非 `Muse`）。
3. **Given** 客戶端使用 Client ID Metadata Document URL（`client_id = "https://app.example/client.json"`，內含 `redirect_uris: ["https://app.example/cb"]` 與 `client_name: "Muse"`）
   **When** 開啟 `GET /oauth/authorize`
   **Then** 頁面顯示 `app.example`，不顯示 `Muse`。
4. **Given** 使用內建固定 `client_id=muse`
   **When** (a) 以 `redirect_uri=https://agent.meta.ai/api/hatch/oauth/callback` 開啟 `GET /oauth/authorize`；(b) 以 `redirect_uri=https://evil.example/cb` 開啟 `GET /oauth/authorize`
   **Then** (a) 回傳 HTTP `200`，`<h1>` 顯示 `讓 Muse 替你跟朋友傳訊息？`；(b) 回傳 HTTP `400`。

**檢查方式**：自動測試，加在 `src/test.ts`，執行 `npm test`。

**不可發生的回歸**：
- `POST /oauth/register` 仍接受帶 `client_name` 欄位的請求並回傳 `201`（相容標準 MCP/OAuth 2.0 動態註冊客戶端）。
- `muse` 固定 `client_id` 的完整授權、換取 token 與 `list_my_agents` 流程維持正常。
- 既有 `src/test.ts` 中 `https://client.example/cb` 的 `name` 仍為 `client.example`。

---

### S4（ALAN）：驗證備份與 `DB_KEY` 可實際還原啟動

**範圍**：需要 Alan 密碼管理器中保存的 `DB_KEY`、Oracle VM、本機 `D:\Backups\pal-bridge` 與 Altare 異地備份。不阻擋實作迴圈。

**人工檢查清單**：
- [ ] **比對 `DB_KEY` 指紋（不把金鑰印出或存檔）**：
  - 在 VM 執行 `ssh oci "sed -n 's/^DB_KEY=//p' ~/pal-bridge-data/env | tr -d '\r\n' | sha256sum"`。
  - 在本機從密碼管理器貼入保存的 `DB_KEY` 計算同一 SHA-256（例如 PowerShell 讀入 secure input 後計算 SHA-256），確認兩邊 64 字元雜湊完全一致。
- [ ] **驗證本機備份檔已加密且可通過 `privacy-check`**：
  - 複製最新一份 `D:\Backups\pal-bridge\hc-*.db` 到暫存路徑（不動原檔）。
  - 確認檔案前 15 bytes **不是** `SQLite format 3`。
  - 以保存的 `DB_KEY` 與該暫存檔 `DB_PATH` 執行 `npm run -s privacy-check`，確認輸出 `PRIVACY OK` 且使用者人數符合現況（不報密鑰錯誤或表結構錯誤）。
- [ ] **驗證伺服器能從備份檔實際啟動**：
  - 以暫存埠（例如 `PORT=3499`）、暫存備份檔 `DB_PATH` 與保存的 `DB_KEY` 執行 `npm start`。
  - 確認 `curl -sf http://localhost:3499/healthz` 回傳 `{"ok":true}` 且無啟動錯誤；隨後停止暫存伺服器並刪除暫存備份複本（含 `-wal` / `-shm`）。
- [ ] **驗證 Altare 異地備份**：
  - 檢查 `ssh oci "tail -n 3 ~/pal-bridge-data/offsite.log"` 最新一筆為 24 小時內且狀態 `OK`。
  - 從 Altare 拉回最新一份 `hc-*.db` 到暫存路徑，重複上述 `privacy-check` 與 `healthz` 啟動驗證後刪除暫存檔。

---

### S5（LOOP）：所有回應補齊安全標頭（由 Node 輸出）

**目標**：在 Node（`src/web.ts`、`src/oauth.ts`、`src/server.ts`）統一補齊首頁 `rawHtml`、`page()` 與 API/檔案回應的安全標頭（含 `Strict-Transport-Security`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Content-Security-Policy`），不依賴 Caddy 另外改寫；CSP **不得**包含 `form-action`，以免阻擋授權同意後的 302 導回外部 Agent `redirect_uri`。

**驗收標準**：
1. **Given** 伺服器啟動中
   **When** 請求 `GET /`（首頁，`rawHtml`）
   **Then** 回應 HTTP `200` 且包含以下標頭：
   - `x-content-type-options: nosniff`
   - `x-frame-options: DENY`
   - `strict-transport-security` 含 `max-age=` 且秒數 `>= 31536000`
   - `referrer-policy: no-referrer`
   - `content-security-policy` 包含 `frame-ancestors 'none'`、`object-src 'none'`、`base-uri 'none'`，允許既有 inline style/script 與 Google Fonts（`https://fonts.googleapis.com`、`https://fonts.gstatic.com`）與 `data:` 圖片（`site.css` 的 `--grain`），且**不得包含** `form-action`。
2. **Given** 伺服器啟動中
   **When** 依序請求 `GET /join/<valid_token>`、`GET /join/invalid`（404）、`GET /oauth/authorize?...`、`GET /privacy`、`GET /terms`、`GET /film`
   **Then** 每個回應都包含 `x-content-type-options: nosniff`、`x-frame-options: DENY`、`strict-transport-security`（`max-age >= 31536000`）、`content-security-policy`（含 `frame-ancestors 'none'` 且**不含** `form-action`）；且 `/oauth/authorize` 維持 `referrer-policy: same-origin`。
3. **Given** 伺服器啟動中
   **When** 請求非 HTML 端點：`GET /healthz`、`GET /.well-known/oauth-authorization-server`、`POST /oauth/token`、`POST /mcp`（含 `401` 與 `200`）、`GET /film.jpg`
   **Then** 每個回應都包含 `x-content-type-options: nosniff` 與 `strict-transport-security`（`max-age >= 31536000`）。
4. **Given** 瀏覽器完成 `/oauth/authorize` 表單送出（同源 `Origin`）
   **When** 檢查 `POST /oauth/authorize` 與 `passPage` 回應標頭
   **Then** 兩者皆無 `form-action` 指令，授權表單可正常送出並透過 302 或返回按鈕跳轉至外部 `https://client.example/cb`；且首頁 `/` 與 `/join/<token>` 的 inline `<script>` / `<style>` 符合 CSP 允許範圍。

**檢查方式**：自動測試，加在 `src/test.ts`，執行 `npm test`。

**不可發生的回歸**：
- `/oauth/authorize` 的 `Referrer-Policy` 仍為 `same-origin`（不得改成 `no-referrer`，否則跨瀏覽器送表單會因 `Origin: null` 回 `403`）。
- `/` 首頁的佔位符替換、`explainer.html`、`/film` 影片播放與 `Range` 請求維持正常。

---

### S6：存取日誌不得記錄 `/join/<invite token>` 與客戶端 IP（拆分 LOOP + ALAN）

#### S6a（LOOP）：Node 伺服器日誌不洩漏敏感資訊

**驗收標準**：
1. **Given** 測試啟動 `src/server.ts` 並完整擷取其 `stdout` 與 `stderr`
   **When** 依序發送：有效與無效的 `GET /join/<invite_token>`、帶 `X-Forwarded-For: 203.0.113.77` 的請求、OAuth 註冊與授權（暱稱 `LogProbeUser`）、取得 `通行碼` 與 `連接碼`、呼叫 `send_message`（內容含 `SECRET_MSG_999`）、觸發 `400` / `404` / `429` 回應
   **Then** 整個測試期間收集到的 `stdout` 與 `stderr` 字串中，完全不得出現：該 `invite_token`、`/join/`、`203.0.113.77`、`LogProbeUser`、`SECRET_MSG_999`、核發的 `access_token`、`refresh_token`、`通行碼` 或 `連接碼`。
2. **Given** 伺服器處理請求過程拋出內部錯誤（`500`）或收到異常請求（如惡意 URL `GET //`、畸形 JSON）
   **When** 檢查 `src/server.ts` / `src/oauth.ts` / `src/web.ts` 的 `console.log` 與 `console.error` 輸出
   **Then** 錯誤日誌不得印出 `req.url`、`req.headers`（包含 `authorization`、`cookie`、`x-forwarded-for`）或使用者內容。

**檢查方式**：自動測試，加在 `src/test.ts`（獨立 `startServer` 並將 `stdout`、`stderr` 皆改為 `pipe` 收集斷言），執行 `npm test`。

**不可發生的回歸**：
- 既有的每小時純數字效能統計（`last hour: ... mcp requests, p95 ... ms, slowest tick ... ms`）與啟動訊息 `listening on <port>` 維持不變。

#### S6b（ALAN）：VM Caddyfile 存取日誌過濾

**範圍**：需要存取 Oracle VM 上的 `/opt/floorplan/caddy/Caddyfile` 與 `caddy` Docker 容器。不阻擋實作迴圈。

**人工檢查清單**：
- [ ] 檢查 `/opt/floorplan/caddy/Caddyfile` 中 `pal-bridge.app` 與舊 `/hangout` 區塊的 `log` 設定：關閉 access log（`log { output discard }`），或以 `format filter` 刪除/遮蔽 `request>uri`（至少 `/join/*`）、`request>remote_ip`、`request>client_ip`、`request>headers>X-Forwarded-For`。
- [ ] 套用並重載 Caddy 後，發送測試請求 `curl -sI https://pal-bridge.app/join/LOGCHECK_TOKEN_9999`。
- [ ] 檢查 `docker logs caddy --since 5m` 與 Caddy log 檔，確認找不到 `LOGCHECK_TOKEN_9999`、`/join/` 以及發起請求的 IP。

---

### S7（LOOP）：修復 Client ID Metadata Document 的 DNS Rebinding 缺口

**目標**：修改 `src/oauth.ts` 的 `redirectUris`，比照 `src/wake.ts` 在實際連線時使用自訂 `lookup` 綁定已通過 `isPublic()` 檢查的 IP，消除「先 `dns.promises.lookup` 再 `fetch()` 重新解析」的 TOCTOU / DNS rebinding 缺口。

**驗收標準**：
1. **Given** 測試注入一個模擬 DNS 解析器：第 1 次解析 `rebind.example` 回傳公開 IP `93.184.216.34`，第 2 次解析回傳 `127.0.0.1`
   **When** 對 `client_id = "https://rebind.example/client.json"` 呼叫 `redirectUris`
   **Then** 模擬 DNS 解析器在整次取得過程中只被呼叫 **1 次**（絕不二次解析），實際建立連線使用的目標位址就是第 1 次檢查過的 `93.184.216.34`，絕不連線到 `127.0.0.1`。
2. **Given** 模擬 DNS 解析器對某主機回傳非公開位址（單獨 `127.0.0.1`、`10.0.0.1`、`169.254.169.254`、`::1`、`::ffff:127.0.0.1`，或混合列表 `[93.184.216.34, 10.0.0.1]`）
   **When** 呼叫 `redirectUris`（或透過 `GET /oauth/authorize?client_id=...` 觸發）
   **Then** 在建立任何網路連線前就中止，連線次數為 `0`，`redirectUris` 回傳 `null`（`/oauth/authorize` 回傳 HTTP `400`）。
3. **Given** Client ID Metadata Document 端點回傳 `302` 轉址、回應 body 超過 `20_000` bytes、逾時超過 `5000` ms，或 `client_id` 含非 `https:`、自訂 port、帳號密碼、IP 字面值或 `localhost.`
   **When** 呼叫 `redirectUris`
   **Then** 不跟隨轉址、超過大小上限即中止、上述所有情況一律回傳 `null`（`/oauth/authorize` 回傳 HTTP `400`）。
4. **Given** 模擬解析器回傳公開 IP 且模擬 HTTPS 回應回傳 `200` 與 `{"redirect_uris":["https://app.example/cb"]}`
   **When** 呼叫 `redirectUris("https://app.example/client.json")`
   **Then** 回傳 `["https://app.example/cb"]`；若其中包含不合法的 `redirect_uri`（如 `http://evil.example/cb`）則回傳 `null`。

**檢查方式**：自動測試，加在 `src/engine.test.ts`（對 `redirectUris` 以可注入的 `lookup` / 請求層做單元測試，與 `wake.ts` 測試模式一致）並保留 `src/test.ts` 既有 URL 拒絕測試，執行 `npm test`。

**不可發生的回歸**：
- `oauth_clients` 內已動態註冊的 `client_id` 與內建 `muse` 不觸發任何對外 DNS/HTTPS 請求，行為不變。
- `src/wake.ts` 的 `isPublic` 與喚醒連線行為維持正常。

---

### S8（LOOP）：使用者自助刪除帳號工具

**目標**：新增 MCP 工具 `delete_my_account`，讓使用者能徹底刪除自己的帳號與所有關聯資料，所有登入憑證立刻失效，且對好友維持靜默移除、不破壞其他人的資料與外鍵完整性。

**驗收標準**：
1. **Given** 使用者已登入（任意已連接的 Agent）
   **When** 檢查 `listTools()` 並先不帶確認參數或傳 `confirm: false` 呼叫 `delete_my_account`
   **Then** 工具 `delete_my_account` 存在，標註 `readOnlyHint: false`、`destructiveHint: true`、`openWorldHint: false`，說明寫明不可復原且僅能在使用者於本對話明確要求時呼叫；未傳 `confirm: true` 時回傳錯誤（`isError: true`），且帳號與所有資料保持完整未動。
2. **Given** 使用者 A 擁有：兩個已接上的 Agent（含 access token 與 refresh token）、一組通行碼、一個未用連接碼、一個已記憶的 `hc_browser` cookie、已綁定 Google（或 Meta）登入、一筆未用邀請連結、自己的圈子/據點/週模板/忙碌時段/願望/規則/喚醒網址、與好友 B 的雙向訊息、以及參與由好友 B 發起的即將到來已成團行程
   **When** A 呼叫 `delete_my_account({ confirm: true })`
   **Then** 工具回傳成功（非 `isError`），且以下所有認證方式立刻全部失效：
   - A 的所有 access token 呼叫 `/mcp` 皆回傳 HTTP `401`。
   - A 的所有 refresh token 呼叫 `/oauth/token` 皆回傳 HTTP `400` `{"error":"invalid_grant"}`。
   - A 的通行碼與連接碼在 `POST /oauth/authorize` 回傳「這組碼不對」。
   - 帶著 A 原本 `hc_browser` cookie 開啟 `GET /oauth/authorize`，頁面不再出現「繼續用「A」」。
   - 以 A 原本的 Google / Meta `sub` 重新登入時，被視為全新使用者（重問暱稱，不連回舊帳號）。
3. **Given** 上述 A 呼叫 `delete_my_account({ confirm: true })` 完成後
   **When** 在 `PRAGMA foreign_keys = ON` 下查詢 SQLite 各資料表，並存取 A 先前建立的邀請連結 `GET /join/<token>`
   **Then**
   - `users`、`tokens`（及任何 refresh token 表）、`token_keys`、`link_codes`、`oauth_codes`、`friends`（`user_id` 與 `friend_id` 兩側）、`messages`（`from_id` 與 `to_id` 雙向）、`invites`（`owner_id`）、`circles`（`owner_id`）、`memberships`、`default_circles`、`anchors`、`templates`、`busy`、`wishes`（`user_id`）、`wish_circles`、`wish_people`、`plus_ones`、`friend_yes`、`events`（含 `user_id` 與 `other_id` 等參照）、`shown` 中，皆無任何屬於或參照 A 的殘留列。
   - 存取 A 先前的邀請連結回傳 HTTP `404`。
4. **Given** A 刪除帳號後，好友 B（同時還有另一位好友 C）正常使用系統
   **When** B 呼叫 `get_my_circles`、`get_messages({ person_id: A })`、`send_message({ person_id: A, text: "hi" })`、`get_wish_pool`、`get_updates`
   **Then**
   - `get_my_circles` 的 `friends` 與各 `circles[].people` 中已無 A，但 B 與 C 的好友關係、圈子與訊息完全不受影響。
   - `get_messages` 與 `send_message` 對 A 回傳錯誤（`not a friend`）。
   - `get_wish_pool` 不再出現 A 的願望。
   - `get_updates` 正常回傳無錯誤，且**不得**出現「A 刪除了帳號」之類的特別通知；若 A 原本在 B 發起的已成團行程中，B 依既有機制收到不點名的「人數有變動」或「這次行程有變」通知。
5. **Given** 帳號刪除完成後
   **When** 對該資料庫執行 `src/privacy-check.ts`
   **Then** 退出碼為 `0` 並輸出 `PRIVACY OK`。

**檢查方式**：自動測試，加在 `src/engine.test.ts`（完整表清理與行程退出測試）與 `src/test.ts`（端對端 MCP 工具、token/refresh/cookie/Google 重新登入、好友視角與 `privacy-check`），執行 `npm test`。

**不可發生的回歸**：
- `remove_friend`、`disconnect_agent`、`npm run rekey` 的既有行為維持不變。
- 刪除 A 不會影響 B 與 C 的任何資料、token 或 `O5` 漏斗統計數字。

---

## 新手引導改動（O1–O5）

### O1（LOOP）：好友權限改為即時詢問（Just-in-Time）

**目標**：移除加好友後立即詢問三種權限（`link`、`media`、`file`）的設定步驟；維持預設 `ask`，等到該好友第一次傳來需要許可的訊息時才詢問主人，並允許在回覆該等待訊息時一併設成 `always`。

**驗收標準**：
1. **Given** 使用者 B 剛透過 `join_circle`（或 O3 cookie 自動加好友）成為 A 的好友，且尚未設定 A 的好友權限（`allow_link`、`allow_media`、`allow_file` 皆為 `NULL`）
   **When** B 呼叫 `join_circle`、`get_my_circles`、`get_my_settings`，以及 A、B 各自呼叫 `get_updates`
   **Then**
   - `next_steps` 不得包含 `set_friend_permissions` 或詢問網址／多媒體／檔案權限的指引。
   - `get_updates` 中的 `friend_added` 與 `friend_joined` 事件不得包含 `ask_permissions: true`。
   - `get_my_circles` 中該好友仍顯示預設 `accepts: { link: "ask", media: "ask", file: "ask" }`。
2. **Given** A 在 B 尚未設定權限時，傳送一則含網址（或 `media` / `file` 附件）的訊息給 B
   **When** B 呼叫 `get_updates`
   **Then** 回傳 `kind: "message_waiting"` 的更新，`text` 為 `null`（不洩漏網址或附件 URL），內容指出類型（`網址`／`多媒體`／`檔案`），且回傳的 `message` 或 `handling` 指示 Agent 問主人要不要收這則，以及以後要不要直接收這位好友的這類內容（`always`）。
3. **Given** B 收到上述 `message_waiting`（例如含 `link`，其 `message_id` 為 `M1`），且另有第二則含 `link` 的等待訊息 `M2` 與一則含 `file` 的等待訊息 `M3`
   **When** B 呼叫 `answer_waiting_message({ message_id: M1, accept: true, always_allow: true })`
   **Then**
   - 回傳 `M1` 的完整明文並將 `M1` 標記為已通知。
   - 資料庫 `friends` 中 B 對 A 的 `allow_link` 更新為 `'always'`，而 `allow_media` 與 `allow_file` 維持 `NULL`（`accepts` 仍為 `'ask'`）。
   - `M2`（僅含 `link`）自動轉為 `state = 'ok'`，`M3`（含 `file`）仍維持 `state = 'held'`。
   - 之後 A 再傳含 `link` 的新訊息給 B 時，直接送達（回應不含 `waiting_for_ok: true`，`state = 'ok'`）。
4. **Given** B 收到 A 傳來的 `media` 等待訊息 `M4`
   **When** B 呼叫 `answer_waiting_message({ message_id: M4, accept: true })`（不帶 `always_allow` 或帶 `always_allow: false`）
   **Then** `M4` 成功送達，但 `allow_media` 仍維持預設 `ask`，A 下一則 `media` 訊息仍回傳 `waiting_for_ok: true`。
5. **Given** B 收到等待訊息 `M5`
   **When** B 呼叫 `answer_waiting_message({ message_id: M5, accept: false, always_allow: true })`
   **Then** 工具回傳錯誤（`isError: true`），不改變 `M5` 狀態也不修改 `friends` 權限。

**檢查方式**：自動測試，更新並擴充 `src/engine.test.ts` 與 `src/test.ts`，執行 `npm test`。

**不可發生的回歸**：
- 使用者主動要求變更權限時，`set_friend_permissions`（含設為 `always` / `ask` / `never`）維持正常。
- 純文字訊息永遠直接送達，不受權限影響。
- 設為 `never` 的類型仍在 `send_message` 時當場拒收並告知傳送方。
- 同意前（`state = 'held'`），`get_updates` 與 `get_messages` 絕對不得露出訊息原文或附件網址。

---

### O2（ALAN）：正式環境開啟 Google 登入

**範圍**：程式碼與自動測試（`src/test.ts` 的 `socialLogin()`）已存在，需由 Alan 在 Google Cloud Console 建立 OAuth 憑證並設定於 Oracle VM，再以實機 Muse 驗證。不阻擋實作迴圈。

**人工檢查清單**：
- [ ] 在 Google Cloud Console → Google Auth Platform 建立 Web application OAuth Client，Authorized redirect URI 設為 `https://pal-bridge.app/oauth/google/callback`，發布狀態設為 **In production**，不加額外 scope。
- [ ] 在 Oracle VM 編輯 `~/pal-bridge-data/env`，填入 `GOOGLE_CLIENT_ID` 與 `GOOGLE_CLIENT_SECRET`，執行 `systemctl --user restart pal-bridge`。
- [ ] 以無痕瀏覽器開啟授權頁（`https://pal-bridge.app/oauth/authorize?...`），確認出現「同意，用 Google 帳號連接」；開啟 `https://pal-bridge.app/privacy` 確認顯示「Google 帳號代號」條目。
- [ ] 用手機上的 Muse App 實際走完一次 Google 登入：確認沒有出現 `disallowed_useragent`、Google 同意畫面不要求 Email 或聯絡人、首次登入填暱稱後完成連接；再從另一個瀏覽器用同一個 Google 帳號連接，確認直接進入同一帳號且不重問暱稱、不產生通行碼。
- [ ] 確認未登入 Google 的備援路徑（「開新帳號，只要暱稱」）仍可正常開帳號並取得通行碼。

---

### O3（LOOP）：用邀請 Cookie 省略第二次複製貼上

**目標**：開啟有效的邀請頁 `GET /join/<token>` 時在瀏覽器種下邀請 cookie（如 `hc_invite`）；同一瀏覽器隨後完成 `/oauth/authorize`（含既有 Google/Meta 帳號的 callback）時，伺服器自動將雙方加為好友並消耗該邀請；原本貼給 Agent 的 `join_circle` 句子保留作為跨瀏覽器備援。

**驗收標準**：
1. **Given** 存在一條未用且未過期的邀請連結 `/join/<token>`
   **When** 瀏覽器發送 `GET /join/<token>`（以及對無效連結發送 `GET /join/invalid_token`）
   **Then**
   - 有效邀請回傳 HTTP `200`，`Set-Cookie` 設定 `hc_invite=<token>`，屬性包含 `HttpOnly`、`SameSite=Lax`、範圍涵蓋 `/oauth`（例如 `Path=/oauth` 或根路徑）、**不含** `Domain=`（host-only）、`Max-Age` 為正整數且 `<= 86400`；當 `PUBLIC_URL` 為 `https:` 時必須帶 `Secure`。
   - 開啟邀請頁本身**不會**消耗邀請（重複開啟第二次仍回 `200`）。
   - 無效或已失效的邀請連結回傳 HTTP `404` 且**不設定** `hc_invite` cookie。
2. **Given** 瀏覽器帶著有效的 `hc_invite=<token>` cookie
   **When** 請求 `GET /oauth/authorize?...`（合法 OAuth 參數）
   **Then** 授權頁回傳 HTTP `200`，頁面出現一句簡短明確的提示，告知使用者同意後也會和邀請人成為好友（例如「同意後會一併加邀請你的朋友為好友」），且**不得**顯示邀請人的圈子名稱或大段小字說明；若未帶 `hc_invite` 或 cookie 中的邀請已失效，則不顯示此提示。
3. **Given** 使用者 B 的瀏覽器帶著 A 的有效 `hc_invite=<token>` cookie（該邀請指定 A 的某個圈子）
   **When** B 完成 `/oauth/authorize`（包含：新帳號填暱稱、既有 cookie `reuse`、填 `link_code` / `通行碼`，以及既有 Google 帳號走 `/oauth/google/callback` 直接 grant）
   **Then**
   - 授權正常完成（回傳 `302` 帶 `code` 或 `passPage` 帶 `code`），回應同時清除 `hc_invite`（`Max-Age=0`）且**不得覆蓋**掉同一回應中的 `hc_browser` cookie。
   - A 與 B 立刻成為雙向好友，B 進入 A 該邀請指定的圈子，雙方產生對應 `friend_added` / `friend_joined` 事件。
   - 邀請**精確消耗一次**：`GET /join/<token>` 立刻變為 `404`；第三人 C 呼叫 `join_circle({ invite: token })` 回傳錯誤（`already used` / `not found`）；第三人 C 帶著同樣的 `hc_invite=<token>` 完成 `/oauth/authorize` 不會成為 A 的好友。
4. **Given** 瀏覽器帶著已過期、已使用或不存在的 `hc_invite` cookie
   **When** 使用者完成 `GET /oauth/authorize` 與 `POST /oauth/authorize`
   **Then** 授權流程照常成功核發授權碼與 token，回應清除 `hc_invite`（`Max-Age=0`），不產生任何錯誤或好友關係。
5. **Given** 使用者 A 自己打開自己產生的 `/join/<token>` 取得 `hc_invite=<token>`
   **When** A 在同一瀏覽器以自己的帳號（`reuse`、`通行碼` 或 Google）完成 `/oauth/authorize`
   **Then** 授權照常成功，A **不會**成為自己的好友（`friends` 中無 `user_id = friend_id` 的列），`hc_invite` 被清除，且該邀請連結仍未被消耗（朋友 B 之後仍可使用）。
6. **Given** (a) 使用者在瀏覽器 1 開 `/join/<token>`，但在沒有 `hc_invite` cookie 的瀏覽器 2 完成 OAuth；(b) 惡意網站跨站發送 `POST /oauth/authorize`（`Origin: https://evil.example`）
   **Then** (a) 邀請頁仍包含可複製貼給 Agent 的 `join_circle` 備援句子，完成 OAuth 後雙方尚未成為好友，透過 `join_circle` 呼叫該連結仍可成功加為好友；(b) 跨站 POST 仍回傳 HTTP `403`，無法替使用者完成授權或消耗邀請。

**檢查方式**：自動測試，加在 `src/test.ts`（涵蓋純暱稱、cookie reuse、Google callback、已失效 cookie、自邀、跨瀏覽器備援、cookie 屬性含 `PUBLIC_URL=https://...` 的 `Secure` 檢查與跨站 `403`），執行 `npm test`。

**不可發生的回歸**：
- 既有「沒有邀請 cookie 時」的 OAuth 授權流程（首頁直接接 Agent、固定 `muse`、`hc_browser` 記憶瀏覽器、`link_code` 不設 `hc_browser`）維持完全相同。
- 聊天軟體預覽 `GET /join/<token>` 不消耗邀請連結。

---

### O4（LOOP）：加入後第一個 `next_steps` 引導向邀請人打招呼

**目標**：使用者透過邀請加入成為好友後，回傳給主要 Agent 的 `next_steps` 第一步是引導傳一則簡短招呼訊息給邀請人（且必須先經使用者確認才送出），排在排程設定或其他步驟之前。

**驗收標準**：
1. **Given** 新使用者 B 的主要 Agent 呼叫 `join_circle({ invite })` 成功加入 A 的邀請
   **When** 檢查回傳的 `next_steps` 陣列
   **Then** `next_steps[0]` 明確指示 Agent 詢問使用者是否要透過 `send_message` 傳一則簡短招呼給邀請人 A（包含確認再送出的要求，不得未問主人就自動送出），且排在排程設定（`get_updates`）與任何其他步驟之前；`next_steps` 中不含 `set_friend_permissions`（O1）或約時間設定（`set_weekly_pattern`、`report_calendar`、`set_anchors`）。
2. **Given** 新使用者 B 透過 O3 的邀請 cookie 在 `/oauth/authorize` 自動成為 A 的好友（未呼叫 `join_circle`），尚未傳過任何訊息給 A
   **When** B 的主要 Agent 呼叫 `get_my_circles`
   **Then** 回傳的 `next_steps[0]` 同樣是引導在主人確認後透過 `send_message` 向邀請人 A 傳簡短招呼的步驟，排在任何其他步驟之前。
3. **Given** 上述使用者 B 已呼叫 `send_message` 傳出一則訊息給邀請人 A
   **When** B 再呼叫 `get_my_circles` 或 `get_my_settings`
   **Then** `next_steps` 不再包含向 A 打招呼的步驟。
4. **Given** (a) 使用者剛從首頁建立帳號、尚未有任何好友；(b) 使用者以**非主要 Agent**（`primary: false`）呼叫 `get_my_circles` 或 `join_circle`
   **When** 檢查 `next_steps`
   **Then** (a) `next_steps[0]` 維持詢問要邀哪位朋友（含 `new_invite_link`）；(b) 非主要 Agent 的 `next_steps` 維持空陣列 `[]`。

**檢查方式**：自動測試，加在 `src/test.ts`，執行 `npm test`。

**不可發生的回歸**：
- `send_message` 仍標註 `openWorldHint: true`，伺服器絕不自動代發訊息。
- 第一次許願或 `+1` 時觸發的 `planSteps`（週模板、行事曆、據點）維持正常運作。

---

### O5（LOOP）：純數字轉換漏斗計數

**目標**：記錄五個關鍵步驟的累計數字：開啟邀請頁、顯示授權頁、同意授權、呼叫 `join_circle`、送出第一則訊息；不存也不記錄任何個人識別資料，僅營運者可透過 CLI 讀取總數。

**驗收標準**：
1. **Given** 全新資料庫，透過營運者指令 `npm run funnel`（`src/admin.ts funnel`）查詢初始值
   **When** 依序完成一次完整流程：(1) 有效 `GET /join/<token>`、(2) 有效 `GET /oauth/authorize?...`、(3) 同意授權核發授權碼（含 `POST /oauth/authorize` 或既有 Google callback）、(4) 呼叫 `join_circle` 成功、(5) 該帳號第一次呼叫 `send_message` 成功
   **Then** 執行 `npm run funnel` 回傳合法 JSON 且五個對應計數各為 `1`（建議鍵名：`invite_opened`、`consent_shown`、`consent_given`、`join_circle`、`first_message_sent`）；且無效請求（`GET /join/nope` 回 `404`、無效 `redirect_uri` 回 `400`、跨站 POST 回 `403`、表單驗證失敗、被 `429` 擋下、失敗的 `join_circle`、失敗的 `send_message`）皆**不增加**任何計數。
2. **Given** 同一帳號已成功送出第 1 則訊息（`first_message_sent` 已加 1）
   **When** 該帳號再送出第 2、3 則訊息，或呼叫 `delete_messages` 清空對話後再送出新訊息
   **Then** `first_message_sent` 維持不變（每個帳號最多計入 1 次）；另一位新帳號送出第 1 則訊息時才再加 1。
3. **Given** 已有非零漏斗計數的伺服器重啟（以同一 `DB_PATH` 與 `DB_KEY` 重新啟動）
   **When** 執行 `npm run funnel`
   **Then** 五個總數完整保留，不歸零。
4. **Given** 檢查 SQLite 漏斗資料表結構（`PRAGMA table_info(...)`）與伺服器整個流程的 `stdout` / `stderr`
   **When** 驗證欄位名稱與 log 內容
   **Then** 漏斗資料表只含事件名稱與數值計數欄位，**不含**任何 `user_id`、IP、暱稱或邀請 token 欄位或值；`stdout` / `stderr` 不因漏斗計數印出任何 `user_id`、IP、暱稱或邀請 token。
5. **Given** 已登入使用者的 MCP 工具列表與公開 HTTP 路由
   **When** 檢查 `listTools()` 與 `GET /funnel`、`GET /stats` 等路徑
   **Then** 沒有任何 MCP 工具或公開 HTTP 端點回傳漏斗統計數字（僅營運者本機/VM 指令 `npm run funnel` 可讀取）。

**檢查方式**：自動測試，加在 `src/test.ts`（含 `spawnSync` 執行 `src/admin.ts funnel`、伺服器重啟持久化檢查、schema 與 log 檢查），執行 `npm test`。

**不可發生的回歸**：
- `npm run privacy-check` 通過（不把漏斗數字外流至任何使用者輸出）。
- 使用者刪除帳號（S8）後，漏斗總數不損毀且不留任何該帳號的識別資訊。

---

## ID 分類總表

| 類別 | ID 清單 |
|---|---|
| **LOOP**（必須全數通過測試） | `S1`, `S2`, `S3`, `S5`, `S6a`, `S7`, `S8`, `O1`, `O3`, `O4`, `O5` |
| **ALAN**（人工清單，不阻擋迴圈） | `S4`, `S6b`, `O2` |

---

## 全數通過（Done Definition）

所有標記為 **LOOP** 的項目（`S1`, `S2`, `S3`, `S5`, `S6a`, `S7`, `S8`, `O1`, `O3`, `O4`, `O5`）的驗收標準皆已有對應自動測試寫入 `src/engine.test.ts` 與 `src/test.ts`，且下列指令在 repo 根目錄執行皆以退出碼 `0` 結束：

```sh
npm run typecheck
npm test
```

其中 `npm test` 執行的 `node --disable-warning=ExperimentalWarning src/engine.test.ts && node --disable-warning=ExperimentalWarning src/test.ts` 必須在無跳過測試的情況下完整通過（含於 `src/test.ts` 結束前對其測試用資料庫執行 `src/privacy-check.ts` 並確認退出碼 `0` 與輸出 `PRIVACY OK`）。
