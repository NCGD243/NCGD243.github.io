(function () {
    // ================================================================
    // 主页 文件管理器 —— 混合模式
    //
    // 目标文件夹：ChineseCharacters/主页
    //
    // 下载按钮的智能行为：
    //   - 桌面端（Windows/Mac/Linux）：下载到"下载"文件夹
    //   - 移动端（iPad/iPhone/Android）：图片保存到相册，
    //     其他文件保存到"文件"App
    //
    // 实现方式：优先使用 Web Share API (navigator.share)，
    // 移动端 Safari/Chrome 会弹出系统分享菜单，
    // 用户可以选"保存图像"（图片）或"存储到文件"（其他）。
    // 如果 share 不可用或不支持文件，回退到普通下载。
    // ================================================================

    const TARGET_ROOT = '主页';
    const TARGET_PATH = ['ChineseCharacters', '主页'];
    const LS_TOKEN = 'gh-explorer-token-v1';

    const REPO = {
        owner: 'NCGD243',
        repo: 'NCGD243.github.io',
        branch: 'main'
    };

    const MAX_FILE_SIZE = 90 * 1024 * 1024;

    let token = '';
    let currentPath = [];
    let entriesCache = [];
    let zipInProgress = false;

    const $ = id => document.getElementById(id);
    const app = $('app');
    const fileListEl = $('fileList');
    const pathBar = $('pathBar');
    const newFolderBtn = $('newFolderBtn');
    const uploadBtn = $('uploadBtn');
    const downloadZipBtn = $('downloadZipBtn');
    const loginBtn = $('loginBtn');
    const logoutBtn = $('logoutBtn');
    const anyInput = $('anyInput');
    const toastEl = $('toast');
    const dragHint = $('dragHint');
    const statusDot = $('statusDot');
    const statusText = $('statusText');
    const repoTitle = $('repoTitle');

    const loginModal = $('loginModal');
    const loginTokenInput = $('loginTokenInput');
    const loginCancelBtn = $('loginCancelBtn');
    const loginConfirmBtn = $('loginConfirmBtn');

    const textModal = $('textModal');
    const textModalTitle = $('textModalTitle');
    const textModalBody = $('textModalBody');
    const textModalCloseBtn = $('textModalCloseBtn');
    const textModalDownloadBtn = $('textModalDownloadBtn');

    let currentTextEntry = null;

    // ---------- 设备检测 ----------
    const isMobile = (() => {
        const ua = navigator.userAgent || '';
        const isIPad = /iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
        const isIPhone = /iPhone|iPod/.test(ua);
        const isAndroid = /Android/.test(ua);
        return isIPad || isIPhone || isAndroid || /Mobi|Tablet/.test(ua);
    })();

    // Web Share API 是否可用（并且能分享文件）
    const canShareFiles = (() => {
        if (!navigator.canShare) return false;
        try {
            const testFile = new File(['x'], 'test.txt', { type: 'text/plain' });
            return navigator.canShare({ files: [testFile] });
        } catch (e) {
            return false;
        }
    })();

    // ---------- 登录状态 ----------
    function isAdmin() { return !!token; }

    function loadToken() {
        token = localStorage.getItem(LS_TOKEN) || '';
    }
    function saveToken(t) {
        token = t || '';
        if (token) localStorage.setItem(LS_TOKEN, token);
        else localStorage.removeItem(LS_TOKEN);
        updateAuthUI();
    }

    function updateAuthUI() {
        if (isAdmin()) {
            app.classList.add('is-admin');
            statusDot.classList.remove('readonly');
            statusDot.classList.add('admin');
            statusText.textContent = '管理员模式 · 可写入';
            loginBtn.style.display = 'none';
            logoutBtn.style.display = '';
        } else {
            app.classList.remove('is-admin');
            statusDot.classList.remove('admin');
            statusDot.classList.add('readonly');
            statusText.textContent = '只读模式 · 任何人可浏览';
            loginBtn.style.display = '';
            logoutBtn.style.display = 'none';
        }
        repoTitle.textContent = TARGET_ROOT;
    }

    // ---------- 小工具 ----------
    function toast(msg, isError = false) {
        toastEl.textContent = msg;
        toastEl.classList.toggle('error', isError);
        toastEl.classList.add('show');
        clearTimeout(window._toastT);
        window._toastT = setTimeout(() => toastEl.classList.remove('show'), 2500);
    }
    function esc(t) {
        const d = document.createElement('div');
        d.textContent = t;
        return d.innerHTML;
    }
    function formatSize(b) {
        if (b == null) return '—';
        if (b < 1024) return b + ' B';
        if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
        return (b / 1048576).toFixed(2) + ' MB';
    }
    function getExt(n) {
        const m = n.match(/\.([^.]+)$/);
        return m ? m[1].toLowerCase() : '';
    }
    function isImageName(n) {
        return /\.(jpe?g|png|gif|webp|svg|bmp|ico|avif|tiff?|heic|heif)$/i.test(n);
    }
    function isTextName(n) {
        return /\.(txt|md|markdown|json|json5|js|mjs|cjs|jsx|ts|tsx|css|scss|sass|less|html?|xml|svg|yml|yaml|toml|ini|conf|cfg|log|csv|tsv|env|sh|bash|zsh|bat|ps1|py|rb|go|rs|java|c|cc|cpp|h|hpp|cs|php|sql|graphql|gql|vue|svelte|astro)$/i.test(n);
    }
    function isBrowserViewableName(n) {
        return isImageName(n)
            || /\.pdf$/i.test(n)
            || /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus)$/i.test(n)
            || /\.(mp4|webm|ogv|mov|m4v|mkv)$/i.test(n)
            || /\.(txt|md|json|xml|html?|css|js|csv|log|yml|yaml)$/i.test(n);
    }
    function isHiddenFile(n) { return n.startsWith('.'); }
    function fileEmoji(n) {
        const e = getExt(n);
        if (isImageName(n)) return '🖼️';
        if (e === 'pdf') return '📕';
        if (['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus'].includes(e)) return '🎵';
        if (['mp4', 'webm', 'ogv', 'mov', 'm4v', 'mkv'].includes(e)) return '🎬';
        if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'].includes(e)) return '🗜️';
        if (['doc', 'docx'].includes(e)) return '📘';
        if (['xls', 'xlsx', 'csv', 'tsv'].includes(e)) return '📊';
        if (['ppt', 'pptx'].includes(e)) return '📙';
        if (isTextName(n)) return '📄';
        return '📎';
    }

    // 根据文件名猜 MIME type
    function guessMimeType(name) {
        const e = getExt(name);
        const map = {
            jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
            gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
            bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif',
            heic: 'image/heic', heif: 'image/heif',
            tif: 'image/tiff', tiff: 'image/tiff',
            pdf: 'application/pdf',
            mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
            m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
            mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
            txt: 'text/plain', md: 'text/markdown',
            json: 'application/json', xml: 'application/xml',
            zip: 'application/zip'
        };
        return map[e] || 'application/octet-stream';
    }

    function fullPath(relParts) {
        return [...TARGET_PATH, ...relParts].join('/');
    }

    function rawImageUrl(entry) {
        const encodedPath = entry.path.split('/').map(encodeURIComponent).join('/');
        const base = `https://raw.githubusercontent.com/${encodeURIComponent(REPO.owner)}/${encodeURIComponent(REPO.repo)}/${encodeURIComponent(REPO.branch)}/${encodedPath}`;
        const version = entry.sha ? entry.sha.slice(0, 12) : Date.now();
        return `${base}?v=${version}`;
    }

    function rawImageUrlNoCache(entry) {
        const encodedPath = entry.path.split('/').map(encodeURIComponent).join('/');
        return `https://raw.githubusercontent.com/${encodeURIComponent(REPO.owner)}/${encodeURIComponent(REPO.repo)}/${encodeURIComponent(REPO.branch)}/${encodedPath}?t=${Date.now()}`;
    }

    // ---------- GitHub API ----------
    async function gh(method, apiPath, body, { auth = false } = {}) {
        let path = apiPath;
        let query = '';
        const qIndex = apiPath.indexOf('?');
        if (qIndex !== -1) {
            path = apiPath.slice(0, qIndex);
            query = apiPath.slice(qIndex);
        }
        const encodedPath = path.split('/').map(encodeURIComponent).join('/');
        const url = `https://api.github.com/repos/${REPO.owner}/${REPO.repo}/contents/${encodedPath}${query}`;

        const headers = {
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28'
        };
        if (auth) {
            if (!token) throw new Error('需要管理员登录');
            headers['Authorization'] = `Bearer ${token}`;
        }
        const opts = { method, headers };
        if (body) {
            headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(body);
        }
        const res = await fetch(url, opts);
        if (res.status === 404) return { __notFound: true };

        if (!res.ok) {
            let errBody = {};
            try { errBody = await res.json(); } catch (e) { /* ignore */ }
            const msg = errBody.message || res.statusText;

            if (res.status === 401) {
                saveToken('');
                throw new Error('Token 无效或已过期，已自动退出登录');
            }
            if (res.status === 403) {
                const isRateLimit = /rate limit|secondary rate limit|abuse/i.test(msg)
                    || res.headers.get('x-ratelimit-remaining') === '0';
                if (isRateLimit) {
                    throw new Error('GitHub 请求过于频繁，请稍后再试：' + msg);
                }
                throw new Error('权限不足：' + msg);
            }
            if (res.status === 409 || res.status === 422) {
                throw new Error('数据冲突（可能是缓存延迟），请重试：' + msg);
            }
            throw new Error(msg);
        }
        return res.json();
    }

    async function listFolder(apiPath) {
        const data = await gh('GET', `${apiPath}?ref=${encodeURIComponent(REPO.branch)}`);
        if (data.__notFound) return { notFound: true, entries: [] };
        if (!Array.isArray(data)) return { notFound: false, entries: [data] };
        return { notFound: false, entries: data };
    }

    async function listFolderAfterWrite(apiPath, { expectName, absentName } = {}) {
        const MAX_TRIES = 8;
        let last = null;
        let lastErr = null;
        for (let i = 0; i < MAX_TRIES; i++) {
            try {
                const res = await listFolder(apiPath);
                last = res;
                if (absentName && !res.entries.some(e => e.name === absentName)) return res;
                if (expectName && res.entries.some(e => e.name === expectName)) return res;
                if (!expectName && !absentName) return res;
            } catch (e) {
                lastErr = e;
                console.warn('listFolder 重试失败：', e.message);
            }
            await new Promise(r => setTimeout(r, 500 + i * 400));
        }
        if (last) return last;
        if (lastErr) throw lastErr;
        return await listFolder(apiPath);
    }

    function fileToBase64(file) {
        return new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => {
                const s = r.result;
                resolve(s.slice(s.indexOf(',') + 1));
            };
            r.onerror = () => reject(r.error);
            r.readAsDataURL(file);
        });
    }

    function base64ToText(b64) {
        try {
            const clean = b64.replace(/\n/g, '');
            const binary = atob(clean);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            return new TextDecoder('utf-8').decode(bytes);
        } catch (e) {
            return null;
        }
    }

    // base64 → Blob（带 MIME type）
    function base64ToBlob(b64, mime) {
        const clean = b64.replace(/\n/g, '');
        const binary = atob(clean);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return new Blob([bytes], { type: mime || 'application/octet-stream' });
    }
    // ---------- 登录对话框 ----------
    function openLoginModal() {
        return new Promise((resolve, reject) => {
            loginTokenInput.value = '';
            loginModal.classList.add('show');
            loginTokenInput.focus();

            const cleanup = () => {
                loginModal.classList.remove('show');
                loginConfirmBtn.removeEventListener('click', onConfirm);
                loginCancelBtn.removeEventListener('click', onCancel);
                loginTokenInput.removeEventListener('keydown', onKey);
            };
            const onConfirm = async () => {
                const v = loginTokenInput.value.trim();
                if (!v) { toast('Token 不能为空', true); return; }
                try {
                    const res = await fetch(`https://api.github.com/repos/${REPO.owner}/${REPO.repo}`, {
                        headers: {
                            'Authorization': `Bearer ${v}`,
                            'Accept': 'application/vnd.github+json'
                        }
                    });
                    if (!res.ok) {
                        const j = await res.json().catch(() => ({}));
                        throw new Error(j.message || res.statusText);
                    }
                } catch (e) {
                    toast('登录失败：' + e.message, true);
                    return;
                }
                saveToken(v);
                cleanup();
                toast('👑 已登录为管理员');
                resolve();
            };
            const onCancel = () => { cleanup(); reject(new Error('cancelled')); };
            const onKey = (e) => {
                if (e.key === 'Enter') onConfirm();
                if (e.key === 'Escape') onCancel();
            };

            loginConfirmBtn.addEventListener('click', onConfirm);
            loginCancelBtn.addEventListener('click', onCancel);
            loginTokenInput.addEventListener('keydown', onKey);
        });
    }

    async function ensureAdmin() {
        if (isAdmin()) return true;
        try {
            await openLoginModal();
            return true;
        } catch (e) {
            return false;
        }
    }

    // ---------- 智能保存/下载 ----------
    // 桌面：触发浏览器下载
    // 移动：调用系统分享菜单（可以"保存到相册"/"存储到文件"）
    async function saveOrDownload(entry, { blobOverride, mimeOverride } = {}) {
        try {
            // 显示正在处理
            const isImage = isImageName(entry.name);
            const actionWord = isMobile
                ? (isImage ? '保存到相册' : '存储')
                : '下载';
            toast(`⏳ 正在准备${actionWord} ${entry.name}…`);

            // 获取文件内容
            let blob = blobOverride;
            let mime = mimeOverride || guessMimeType(entry.name);

            if (!blob) {
                const data = await gh('GET', `${entry.path}?ref=${encodeURIComponent(REPO.branch)}`);
                if (data.__notFound || !data.content) throw new Error('内容不可用');
                blob = base64ToBlob(data.content, mime);
            }

            const file = new File([blob], entry.name, { type: mime });

            // 移动端 + 支持 Web Share API → 弹出系统分享菜单
            if (isMobile && canShareFiles) {
                try {
                    await navigator.share({
                        files: [file],
                        title: entry.name,
                        text: entry.name
                    });
                    toast(`✅ 已分享 ${entry.name}`);
                    return;
                } catch (shareErr) {
                    // 用户取消分享不算错误
                    if (shareErr.name === 'AbortError') {
                        toast('已取消');
                        return;
                    }
                    // 其他错误：回退到下载
                    console.warn('Share 失败，回退到下载：', shareErr);
                }
            }

            // 桌面端 / Share 不可用 → 普通下载
            const blobUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = blobUrl;
            a.download = entry.name;
            // iOS Safari 会提示"存储到文件"，用户体验尚可
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(blobUrl), 3000);

            toast(`✅ ${actionWord} ${entry.name}`);
        } catch (e) {
            console.error(e);
            toast('失败：' + e.message, true);
        }
    }

    // ---------- 打开文件 ----------
    function openFileInNewTab(entry) {
        const url = rawImageUrlNoCache(entry);
        window.open(url, '_blank', 'noopener');
    }

    async function openTextPreview(entry) {
        currentTextEntry = entry;
        textModalTitle.textContent = entry.name;
        textModalBody.innerHTML = `<div class="loading">正在加载…</div>`;
        textModal.classList.add('show');

        try {
            const data = await gh('GET', `${entry.path}?ref=${encodeURIComponent(REPO.branch)}`);
            if (data.__notFound || !data.content) throw new Error('内容不可用');

            const text = base64ToText(data.content);
            if (text === null) throw new Error('无法解码文本');

            textModalBody.innerHTML = `<pre>${esc(text)}</pre>`;
        } catch (e) {
            console.error(e);
            textModalBody.innerHTML = `<div class="error">加载失败：${esc(e.message)}</div>`;
        }
    }

    function closeTextModal() {
        textModal.classList.remove('show');
        currentTextEntry = null;
        textModalBody.innerHTML = '';
    }

    async function downloadCurrentText() {
        if (!currentTextEntry) return;
        try {
            const data = await gh('GET', `${currentTextEntry.path}?ref=${encodeURIComponent(REPO.branch)}`);
            if (data.__notFound || !data.content) throw new Error('内容不可用');
            const mime = guessMimeType(currentTextEntry.name);
            const blob = base64ToBlob(data.content, mime);
            await saveOrDownload(currentTextEntry, { blobOverride: blob, mimeOverride: mime });
        } catch (e) {
            toast('失败：' + e.message, true);
        }
    }

    function handleDoubleClick(entry) {
        if (entry.type === 'dir') {
            openFolder(entry.name);
            return;
        }
        // 图片：移动端 → 直接保存到相册；桌面端 → 新标签页打开
        if (isImageName(entry.name)) {
            if (isMobile) {
                // 移动端：直接弹出保存
                saveOrDownload(entry);
            } else {
                // 桌面：新标签页打开大图
                openFileInNewTab(entry);
            }
            return;
        }
        if (isBrowserViewableName(entry.name) && !isTextName(entry.name)) {
            openFileInNewTab(entry);
            return;
        }
        if (isTextName(entry.name)) {
            openTextPreview(entry);
            return;
        }
        saveOrDownload(entry);
    }
    // ---------- 下载按钮 ----------
    async function downloadFile(entry) {
        await saveOrDownload(entry);
    }

    // ---------- 移动文件到目标文件夹 ----------
    async function moveEntry(sourceEntry, targetFolderName) {
        if (!await ensureAdmin()) return;

        if (sourceEntry.type !== 'file') {
            toast('目前只支持移动文件（不支持移动文件夹）', true);
            return;
        }

        const sourcePath = sourceEntry.path;
        const fileName = sourceEntry.name;
        const targetFolderPath = [...currentPath, targetFolderName].join('/');
        const targetFullPath = fullPath([...currentPath, targetFolderName]);
        const destPath = `${targetFullPath}/${fileName}`;

        if (sourcePath === destPath) return;

        try {
            const { entries: targetEntries } = await listFolder(targetFullPath);
            if (targetEntries.some(e => e.name === fileName)) {
                if (!confirm(`目标文件夹 "${targetFolderName}" 中已存在 "${fileName}"，要覆盖吗？`)) return;
            }
        } catch (e) {
            console.warn('检查目标文件夹失败（继续尝试移动）：', e.message);
        }

        toast(`📦 正在移动 ${fileName} → ${targetFolderName}/…`);

        try {
            const srcData = await gh('GET', `${sourcePath}?ref=${encodeURIComponent(REPO.branch)}`, null, { auth: true });
            if (srcData.__notFound || !srcData.content) throw new Error('读取源文件失败');

            const destExists = await gh('GET', `${destPath}?ref=${encodeURIComponent(REPO.branch)}`, null, { auth: true });
            const destBody = {
                message: `移动 ${fileName} 到 ${targetFolderPath}`,
                content: srcData.content.replace(/\n/g, ''),
                branch: REPO.branch
            };
            if (!destExists.__notFound && destExists.sha) {
                destBody.sha = destExists.sha;
            }
            await gh('PUT', destPath, destBody, { auth: true });

            if (!sourceEntry.sha) throw new Error('缺少源文件 SHA');
            await gh('DELETE', sourcePath, {
                message: `移动 ${fileName} 到 ${targetFolderPath}（删除源文件）`,
                sha: sourceEntry.sha,
                branch: REPO.branch
            }, { auth: true });

            toast(`✅ 已移动 ${fileName} → ${targetFolderName}/`);
            await render({ absentName: fileName });
        } catch (e) {
            console.error(e);
            toast('移动失败：' + e.message, true);
            await render();
        }
    }

    // ---------- ZIP 备份 ----------
    function downloadRepoZip() {
        if (zipInProgress) return;
        zipInProgress = true;

        const originalText = downloadZipBtn.innerHTML;
        downloadZipBtn.disabled = true;
        downloadZipBtn.innerHTML = '<span>⏳</span> 下载中…';

        const url = `https://codeload.github.com/${REPO.owner}/${REPO.repo}/zip/refs/heads/${encodeURIComponent(REPO.branch)}`;
        const a = document.createElement('a');
        a.href = url;
        a.download = `${REPO.repo}.zip`;
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);

        setTimeout(() => {
            zipInProgress = false;
            downloadZipBtn.disabled = false;
            downloadZipBtn.innerHTML = originalText;
            toast('✅ 已开始下载 ZIP');
        }, 1000);
    }

    // ---------- 渲染 ----------
    async function render(opts = {}) {
        fileListEl.innerHTML = `<div class="loading-state">正在加载 ${esc(TARGET_ROOT)}…</div>`;

        try {
            let result;
            if (opts.expectName || opts.absentName) {
                result = await listFolderAfterWrite(fullPath(currentPath), opts);
            } else {
                result = await listFolder(fullPath(currentPath));
            }

            const { notFound, entries } = result;

            if (notFound) {
                if (currentPath.length === 0) {
                    fileListEl.innerHTML = `
        <div class="panel">
          <h2>📂 未找到 <code>${TARGET_ROOT}</code> 文件夹</h2>
          <p>仓库在 <code>${esc(REPO.branch)}</code> 分支上还没有 <code>ChineseCharacters/主页</code> 文件夹。</p>
          <button class="btn btn-primary" id="createRootBtn">➕ 创建 ChineseCharacters/主页 文件夹</button>
        </div>`;
                    $('createRootBtn').addEventListener('click', createRootFolder);
                    return;
                }
                fileListEl.innerHTML = `<div class="empty-state">⚠️ 未找到文件夹</div>`;
                return;
            }

            entriesCache = entries;
            const visibleEntries = entries.filter(e => !isHiddenFile(e.name));

            visibleEntries.sort((a, b) => {
                if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
                return a.name.localeCompare(b.name);
            });

            renderBreadcrumb();

            if (!visibleEntries.length) {
                fileListEl.innerHTML = `<div class="empty-state">📭 此文件夹为空</div>`;
                return;
            }

            // 下载按钮的 tooltip 根据设备变化
            const downloadTitle = isMobile ? '保存' : '下载';

            let html = '';
            for (const entry of visibleEntries) {
                const isFolder = entry.type === 'dir';
                const isImage = !isFolder && isImageName(entry.name);
                const isText = !isFolder && isTextName(entry.name);
                const viewable = !isFolder && isBrowserViewableName(entry.name);
                const openable = isFolder || viewable || isText;

                const draggable = isAdmin() && !isFolder;

                let thumb;
                if (isImage) {
                    const imgUrl = rawImageUrl(entry);
                    thumb = `<img class="item-thumb" src="${imgUrl}" loading="lazy"
                onerror="this.outerHTML='<span class=\\'item-icon\\' title=\\'图片加载失败\\'>🖼️</span>'; console.warn('图片加载失败:', '${esc(imgUrl)}');">`;
                } else if (isFolder) {
                    thumb = `<span class="item-icon">📁</span>`;
                } else {
                    thumb = `<span class="item-icon" title="${esc(getExt(entry.name) || 'file')}">${fileEmoji(entry.name)}</span>`;
                }

                html += `
      <div class="item ${openable ? 'openable' : ''}" ${draggable ? 'draggable="true"' : ''} data-name="${esc(entry.name)}" data-type="${entry.type}" data-sha="${esc(entry.sha || '')}" data-path="${esc(entry.path)}">
        ${thumb}
        <span class="item-name ${isFolder ? 'folder' : ''}">${esc(entry.name)}</span>
        ${!isFolder ? `<span class="item-meta">${formatSize(entry.size)}</span>` : ''}
        <div class="item-actions">
          ${isFolder ? `<button class="icon-btn open-folder" data-folder="${esc(entry.name)}" title="打开">📂</button>` : ''}
          ${!isFolder ? `<button class="icon-btn download-btn" data-name="${esc(entry.name)}" data-path="${esc(entry.path)}" data-sha="${esc(entry.sha || '')}" title="${downloadTitle}">⬇️</button>` : ''}
          <button class="icon-btn delete-item admin-only" data-path="${esc(entry.path)}" data-type="${entry.type}" data-sha="${esc(entry.sha || '')}" title="删除（需管理员）">🗑️</button>
        </div>
      </div>`;
            }
            fileListEl.innerHTML = html;

            fileListEl.querySelectorAll('.open-folder').forEach(b =>
                b.addEventListener('click', e => { e.stopPropagation(); openFolder(b.dataset.folder); }));

            fileListEl.querySelectorAll('.download-btn').forEach(b =>
                b.addEventListener('click', e => {
                    e.stopPropagation();
                    downloadFile({
                        name: b.dataset.name,
                        path: b.dataset.path,
                        sha: b.dataset.sha
                    });
                }));

            fileListEl.querySelectorAll('.delete-item').forEach(b =>
                b.addEventListener('click', e => { e.stopPropagation(); deleteEntry(b.dataset.path, b.dataset.type, b.dataset.sha); }));

            fileListEl.querySelectorAll('.item').forEach(el =>
                el.addEventListener('dblclick', e => {
                    if (e.target.closest('.icon-btn')) return;
                    const entry = {
                        name: el.dataset.name,
                        type: el.dataset.type,
                        sha: el.dataset.sha,
                        path: el.dataset.path
                    };
                    const full = entriesCache.find(x => x.path === el.dataset.path) || entry;
                    handleDoubleClick(full);
                }));

            attachDragHandlers();
        } catch (err) {
            fileListEl.innerHTML = `<div class="empty-state">⚠️ ${esc(err.message)}</div>`;
        }
    }
    // ---------- 拖拽移动处理 ----------
    function attachDragHandlers() {
        if (!isAdmin()) return;

        const items = fileListEl.querySelectorAll('.item');

        items.forEach(el => {
            const isFolder = el.dataset.type === 'dir';
            const isFile = !isFolder;

            if (isFile) {
                el.addEventListener('dragstart', e => {
                    const path = el.dataset.path;
                    if (!path) return;

                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', path);
                    el.classList.add('dragging');
                    dragHint.textContent = `拖动到目标文件夹以移动「${el.dataset.name}」`;
                    dragHint.classList.add('show');
                });

                el.addEventListener('dragend', () => {
                    el.classList.remove('dragging');
                    dragHint.classList.remove('show');
                    fileListEl.querySelectorAll('.item.drop-target').forEach(x => x.classList.remove('drop-target'));
                });
            }

            if (isFolder) {
                el.addEventListener('dragover', e => {
                    const isDragging = fileListEl.querySelector('.item.dragging');
                    if (!isDragging) return;
                    if (isDragging === el) return;

                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    el.classList.add('drop-target');
                });

                el.addEventListener('dragleave', e => {
                    if (!el.contains(e.relatedTarget)) {
                        el.classList.remove('drop-target');
                    }
                });

                el.addEventListener('drop', async e => {
                    e.preventDefault();
                    e.stopPropagation();
                    el.classList.remove('drop-target');
                    dragHint.classList.remove('show');

                    const dragging = fileListEl.querySelector('.item.dragging');
                    if (!dragging) return;

                    const sourcePath = dragging.dataset.path;
                    const targetFolderName = el.dataset.name;

                    const sourceEntry = entriesCache.find(x => x.path === sourcePath);
                    if (!sourceEntry) {
                        toast('找不到源文件', true);
                        return;
                    }

                    dragging.classList.remove('dragging');

                    await moveEntry(sourceEntry, targetFolderName);
                });
            }
        });

        fileListEl.addEventListener('dragover', e => {
            const isDragging = fileListEl.querySelector('.item.dragging');
            if (isDragging) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
            }
        });

        fileListEl.addEventListener('drop', e => {
            const isDragging = fileListEl.querySelector('.item.dragging');
            if (isDragging) {
                isDragging.classList.remove('dragging');
                dragHint.classList.remove('show');
                fileListEl.querySelectorAll('.item.drop-target').forEach(x => x.classList.remove('drop-target'));
            }
        });
    }

    function renderBreadcrumb() {
        let html = `<span class="crumb" data-path-index="-1">📁 ${esc(TARGET_PATH.join('/'))}</span>`;
        currentPath.forEach((seg, i) => {
            html += `<span>/</span>`;
            const last = i === currentPath.length - 1;
            html += `<span class="crumb ${last ? 'current' : ''}" data-path-index="${i}">📁 ${esc(seg)}</span>`;
        });
        pathBar.innerHTML = html;
        pathBar.querySelectorAll('.crumb[data-path-index]').forEach(c =>
            c.addEventListener('click', () => navigateToIndex(+c.dataset.pathIndex)));
    }

    function openFolder(name) { currentPath.push(name); render(); }
    function navigateToIndex(idx) {
        currentPath = idx < 0 ? [] : currentPath.slice(0, idx + 1);
        render();
    }

    // ---------- 写操作 ----------
    async function createRootFolder() {
        if (!await ensureAdmin()) return;
        try {
            const apiPath = fullPath([]) + '/.gitkeep';
            await gh('PUT', apiPath, {
                message: `创建 ChineseCharacters/主页 文件夹`,
                content: btoa(''),
                branch: REPO.branch
            }, { auth: true });
            toast(`📁 已创建 ChineseCharacters/主页/`);
            await render({ expectName: '主页' });
        } catch (e) { toast('失败：' + e.message, true); }
    }

    async function createNewFolder() {
        if (!await ensureAdmin()) return;
        const name = prompt('新文件夹名称：', '新文件夹');
        if (!name || !name.trim()) return;
        const n = name.trim();
        if (n.includes('/') || n.includes('\\')) { alert('名称不能包含斜杠。'); return; }
        if (entriesCache.some(e => e.name === n)) { alert(`"${n}" 已存在。`); return; }

        const apiPath = fullPath([...currentPath, n]) + '/.gitkeep';
        try {
            await gh('PUT', apiPath, {
                message: `创建文件夹 ${[...currentPath, n].join('/')}`,
                content: btoa(''),
                branch: REPO.branch
            }, { auth: true });
            toast(`📁 已创建 ${n}/`);
            await render({ expectName: n });
        } catch (e) { toast('失败：' + e.message, true); }
    }

    async function deleteEntry(path, type, sha) {
        if (!await ensureAdmin()) return;
        const fileName = path.split('/').pop();

        if (type === 'dir') {
            if (!confirm(`删除文件夹 "${fileName}" 及其所有内容？`)) return;
            try {
                await deleteFolderRecursive(path);
                toast('🗑️ 文件夹已删除');
                await render({ absentName: fileName });
            } catch (e) { toast('失败：' + e.message, true); }
            return;
        }

        if (!sha) { toast('缺少 SHA', true); return; }
        if (!confirm(`删除 "${fileName}"？`)) return;

        try {
            await gh('DELETE', path, {
                message: `删除 ${path}`,
                sha,
                branch: REPO.branch
            }, { auth: true });
            toast('🗑️ 已删除');
            await render({ absentName: fileName });
        } catch (e) { toast('删除失败：' + e.message, true); }
    }

    async function deleteFolderRecursive(path) {
        const { entries } = await listFolder(path);
        for (const entry of entries) {
            if (entry.type === 'dir') {
                await deleteFolderRecursive(entry.path);
            } else {
                await gh('DELETE', entry.path, {
                    message: `删除 ${entry.path}`,
                    sha: entry.sha,
                    branch: REPO.branch
                }, { auth: true });
            }
        }
    }

    async function uploadFiles(files) {
        if (!await ensureAdmin()) return;

        const arr = Array.from(files);
        if (!arr.length) { toast('未选择文件', true); return; }

        let added = 0;
        let skipped = [];
        let errors = [];
        let lastName = null;

        for (const file of arr) {
            if (file.size > MAX_FILE_SIZE) {
                skipped.push(`${file.name} (超过 ${formatSize(MAX_FILE_SIZE)})`);
                continue;
            }

            try {
                let existingSha = null;
                for (const e of entriesCache) {
                    if (e.name === file.name && e.type === 'file') { existingSha = e.sha; break; }
                }
                const apiPath = fullPath([...currentPath, file.name]);
                const base64 = await fileToBase64(file);
                const body = {
                    message: existingSha ? `更新 ${file.name}` : `添加 ${file.name}`,
                    content: base64,
                    branch: REPO.branch
                };
                if (existingSha) body.sha = existingSha;
                await gh('PUT', apiPath, body, { auth: true });
                added++;
                lastName = file.name;
            } catch (e) {
                console.error(e);
                errors.push(`${file.name}: ${e.message}`);
            }
        }

        if (added > 0) {
            toast(`⬆️ 已上传 ${added} 个文件`);
            await render({ expectName: lastName });
        }
        if (skipped.length) toast(`⚠️ 跳过 ${skipped.length} 个过大文件：${skipped[0]}`, true);
        if (errors.length) toast(`⚠️ ${errors.length} 个失败：${errors[0]}`, true);
    }
    // ---------- 事件 ----------
    newFolderBtn.addEventListener('click', createNewFolder);
    uploadBtn.addEventListener('click', () => anyInput.click());
    downloadZipBtn.addEventListener('click', downloadRepoZip);
    loginBtn.addEventListener('click', () => ensureAdmin());
    logoutBtn.addEventListener('click', () => {
        if (!confirm('退出管理员登录？')) return;
        saveToken('');
        toast('已退出登录');
    });

    anyInput.addEventListener('change', async e => {
        if (e.target.files?.length) await uploadFiles(e.target.files);
        anyInput.value = '';
    });

    fileListEl.addEventListener('dragover', e => {
        const isInternalDrag = fileListEl.querySelector('.item.dragging');
        if (isInternalDrag) return;

        e.preventDefault();
        if (isAdmin()) fileListEl.classList.add('drag-over');
    });
    fileListEl.addEventListener('dragleave', e => {
        if (!fileListEl.contains(e.relatedTarget)) fileListEl.classList.remove('drag-over');
    });
    fileListEl.addEventListener('drop', async e => {
        const isInternalDrag = fileListEl.querySelector('.item.dragging');
        if (isInternalDrag) return;

        e.preventDefault();
        fileListEl.classList.remove('drag-over');
        if (!isAdmin()) { toast('请先以管理员身份登录', true); return; }
        const files = e.dataTransfer.files;
        if (!files?.length) return;
        await uploadFiles(files);
    });

    textModalCloseBtn.addEventListener('click', closeTextModal);
    textModal.addEventListener('click', e => {
        if (e.target === textModal) closeTextModal();
    });
    textModalDownloadBtn.addEventListener('click', downloadCurrentText);
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && textModal.classList.contains('show')) {
            closeTextModal();
        }
    });

    // ---------- 启动 ----------
    (async function init() {
        loadToken();
        updateAuthUI();
        await render();
    })();
})();
