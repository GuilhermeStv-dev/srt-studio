/* Aba Biblioteca: animações e vídeos prontos (money numbers, nomes, objetos, vinhetas…)
 * com miniatura animada e inserção na agulha da timeline.
 *
 * Organização esperada (é a que já existe no OneDrive):
 *   <pasta>/<N. Categoria>/[Uploads/][Subgrupo/]arquivo.mov
 * Quando uma pasta tem "Uploads" dentro, só ela é lida: os .aep, Auto-Save e
 * arquivos brutos ficam de fora. Nada é movido nem renomeado; "Adicionar" só copia
 * arquivos novos para dentro da categoria, sem nunca sobrescrever.
 *
 * As miniaturas são tiras de quadros geradas pelo ffmpeg (os .mov com alpha não
 * tocam no navegador do painel) e ficam em cache em <dados do usuário>/SRTX/asset-thumbs. */
(function () {
  'use strict'

  var host = window.SRTXHost
  var fs = host.nodeRequire('fs')
  var path = host.nodeRequire('path')
  var os = host.nodeRequire('os')
  var crypto = host.nodeRequire('crypto')
  var childProcess = host.nodeRequire('child_process')

  var ROOTS_KEY = 'srtx.assets.roots'
  var TRACK_KEY = 'srtx.assets.track'
  var FAVORITES_KEY = 'srtx.assets.favorites'
  var ROOT_SEL_KEY = 'srtx.assets.rootSel'
  var MODE_KEY = 'srtx.assets.mode' // {pasta da categoria: 'tela' | 'adicao' | 'normal'}
  var OVERLAY_ADDED_KEY = 'srtx.assets.overlayRootAdded'
  var MODES = [['normal', 'Normal'], ['tela', 'Tela'], ['adicao', 'Adição']]
  var MEDIA = /\.(mov|mp4|m4v|mxf|webm|avi|mkv|png|jpe?g|gif|tiff?)$/i
  var STILL = /\.(png|jpe?g|gif|tiff?)$/i
  var TEMPLATE = /\.prproj$/i
  var SIDECAR = '.srtx.json'
  var IGNORE_DIR = /(auto-?save|salvamento|\blogs$|_ame$|previews|^\.|\.aep)/i
  var UPLOADS = /^(\d+\.\s*)?uploads?$/i
  var FRAMES = 8
  var THUMB = 150
  var ALL = 'Tudo'
  var FAVORITES = '★ Favoritos'

  var lib = {
    roots: [],
    categories: [], // [{name, dir, mediaDir, root, groups: [nomes], items: [{name, file, group}]}]
    category: ALL,
    group: null,
    query: '',
    favorites: loadSet(FAVORITES_KEY),
    meta: {},
    loaded: false,
    managing: false,
    adding: null // {files: [], category: nome|'' }
  }

  var $ = function (id) { return document.getElementById(id) }

  function notify(message, kind) {
    if (window.SRTXApp) window.SRTXApp.notice(message, kind)
  }

  // ---------- Persistência ----------
  function loadSet(key) {
    try {
      var map = {}
      JSON.parse(localStorage.getItem(key) || '[]').forEach(function (v) { map[v] = true })
      return map
    } catch (error) {
      return {}
    }
  }

  function saveSet(key, map) {
    try { localStorage.setItem(key, JSON.stringify(Object.keys(map))) } catch (error) {}
  }

  function userDataDir() {
    if (process.env.APPDATA) return process.env.APPDATA
    if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support')
    return path.join(os.homedir(), '.config')
  }

  function exists(p) {
    try { return !!p && fs.existsSync(p) } catch (error) { return false }
  }

  function isDir(p) {
    try { return fs.statSync(p).isDirectory() } catch (error) { return false }
  }

  // Pasta padrão: Vídeos/1. After Effects/After Effects dentro do OneDrive.
  function defaultRoots() {
    var oneDrives = []
    if (process.env.OneDrive) oneDrives.push(process.env.OneDrive)
    if (process.env.OneDriveConsumer) oneDrives.push(process.env.OneDriveConsumer)
    var cloud = path.join(os.homedir(), 'Library', 'CloudStorage')
    try {
      fs.readdirSync(cloud).forEach(function (name) {
        if (/^OneDrive/i.test(name)) oneDrives.push(path.join(cloud, name))
      })
    } catch (error) {}
    var found = []
    oneDrives.forEach(function (base) {
      ;['Videos', 'Vídeos'].forEach(function (videos) {
        var candidate = path.join(base, videos, '1. After Effects', 'After Effects')
        if (isDir(candidate) && found.indexOf(candidate) === -1) found.push(candidate)
      })
    })
    return found
  }

  function loadRoots() {
    try {
      var saved = JSON.parse(localStorage.getItem(ROOTS_KEY) || 'null')
      if (saved && saved.length !== undefined) return saved
    } catch (error) {}
    try {
      var config = JSON.parse(fs.readFileSync(path.join(userDataDir(), 'SRTX', 'asset-library.json'), 'utf8'))
      if (config && config.roots && config.roots.length) return config.roots
    } catch (error) {}
    return defaultRoots()
  }

  function saveRoots() {
    try { localStorage.setItem(ROOTS_KEY, JSON.stringify(lib.roots)) } catch (error) {}
  }

  // ---------- Leitura das pastas ----------
  function cleanName(name) {
    return String(name).replace(/^\d+\s*[.\-_)]\s*/, '').trim() || name
  }

  function listDir(dir) {
    try { return fs.readdirSync(dir, { withFileTypes: true }) } catch (error) { return [] }
  }

  // Percorre a pasta: se houver "Uploads" num nível, só ele é lido naquele nível.
  function collect(dir, groupParts, out, depth) {
    if (depth > 6) return
    var entries = listDir(dir)
    var uploads = entries.filter(function (e) { return e.isDirectory() && UPLOADS.test(e.name) })[0]
    if (uploads) return collect(path.join(dir, uploads.name), groupParts, out, depth + 1)
    var names = {}
    entries.forEach(function (entry) { names[entry.name] = true })
    entries.forEach(function (entry) {
      var full = path.join(dir, entry.name)
      var base = entry.name.replace(/\.[^.]+$/, '')
      if (entry.isDirectory()) {
        if (!IGNORE_DIR.test(entry.name)) collect(full, groupParts.concat(cleanName(entry.name)), out, depth + 1)
      } else if (TEMPLATE.test(entry.name)) {
        if (names[base + SIDECAR]) out.push({ name: base, file: full, group: groupParts.join(' / '), template: true })
      } else if (/\.png$/i.test(entry.name) && names[base + '.prproj']) {
        return
      } else if (MEDIA.test(entry.name) && entry.name.charAt(0) !== '.') {
        out.push({ name: entry.name.replace(/\.[^.]+$/, ''), file: full, group: groupParts.join(' / ') })
      }
    })
  }

  function mediaDirFor(dir) {
    var uploads = listDir(dir).filter(function (e) { return e.isDirectory() && UPLOADS.test(e.name) })[0]
    return uploads ? path.join(dir, uploads.name) : dir
  }

  function byName(a, b) { return a.name.localeCompare(b.name, undefined, { numeric: true }) }

  function scan() {
    var categories = []
    lib.roots.forEach(function (root) {
      if (!isDir(root)) return
      var loose = []
      listDir(root).forEach(function (entry) {
        var full = path.join(root, entry.name)
        if (entry.isDirectory()) {
          if (IGNORE_DIR.test(entry.name)) return
          var items = []
          collect(full, [], items, 0)
          if (!items.length) return
          items.sort(byName)
          var groups = []
          items.forEach(function (item) { if (item.group && groups.indexOf(item.group) === -1) groups.push(item.group) })
          var media = mediaDirFor(full)
          // Pasta dividida por marca (ex.: Money Numbers/Uploads/Girowin, Nuevabet…): cada
          // subpasta vira uma categoria própria, "Money Numbers · Girowin".
          if (groups.length >= 2 && items.every(function (item) { return item.group })) {
            groups.sort().forEach(function (group) {
              var own = items.filter(function (item) { return item.group === group })
              var top = path.relative(media, own[0].file).split(path.sep)[0]
              categories.push({
                name: cleanName(entry.name) + ' · ' + group.split(' / ')[0],
                order: entry.name + ' ' + group,
                dir: path.join(media, top),
                mediaDir: path.join(media, top),
                root: root,
                groups: [],
                items: own.map(function (item) {
                  var rest = item.group.split(' / ').slice(1).join(' / ')
                  return { name: item.name, file: item.file, group: rest, template: item.template }
                })
              })
            })
            return
          }
          categories.push({ name: cleanName(entry.name), order: entry.name, dir: full, mediaDir: media, root: root, groups: groups.sort(), items: items })
        } else if (MEDIA.test(entry.name)) {
          loose.push({ name: entry.name.replace(/\.[^.]+$/, ''), file: full, group: '' })
        }
      })
      if (loose.length) categories.push({ name: path.basename(root), order: '~' + root, dir: root, mediaDir: root, root: root, groups: [], items: loose.sort(byName) })
    })
    // Mantém a ordem numérica das pastas (1. Money Numbers, 2. Clubs, …).
    // Agrupa por pasta da biblioteca (na ordem em que foram adicionadas) e, dentro de
    // cada uma, segue a numeração das pastas.
    categories.sort(function (a, b) {
      var ra = lib.roots.indexOf(a.root)
      var rb = lib.roots.indexOf(b.root)
      return ra !== rb ? ra - rb : a.order.localeCompare(b.order, undefined, { numeric: true })
    })
    // Nomes repetidos entre pastas diferentes ganham o nome da pasta-raiz.
    var seen = {}
    categories.forEach(function (c) { seen[c.name] = (seen[c.name] || 0) + 1 })
    categories.forEach(function (c) { if (seen[c.name] > 1) c.name = c.name + ' (' + path.basename(c.root) + ')' })
    lib.categories = categories
    if (lib.category !== ALL && lib.category !== FAVORITES && !findCategory(lib.category)) {
      lib.category = ALL
      lib.group = null
    }
  }

  function loadModes() {
    try { return JSON.parse(localStorage.getItem(MODE_KEY) || '{}') } catch (error) { return {} }
  }

  // Modo de inserção da categoria: escolhido pelo usuário ou, em pastas com
  // "overlay" no caminho, Tela por padrão.
  function categoryMode(category) {
    if (!category) return 'normal'
    var modes = loadModes()
    if (modes[category.dir]) return modes[category.dir]
    return /overlay/i.test(category.root + '/' + category.dir) ? 'tela' : 'normal'
  }

  function setCategoryMode(category, mode) {
    var modes = loadModes()
    modes[category.dir] = mode
    try { localStorage.setItem(MODE_KEY, JSON.stringify(modes)) } catch (error) {}
  }

  // Pasta de overlays em Vídeos (ex.: "13. Overlays") entra na biblioteca uma vez, sozinha.
  function addOverlayRoot() {
    try { if (localStorage.getItem(OVERLAY_ADDED_KEY)) return } catch (error) {}
    var found = null
    defaultRoots().forEach(function (aeRoot) {
      var videos = path.dirname(path.dirname(aeRoot))
      listDir(videos).forEach(function (e) {
        if (!found && e.isDirectory() && /overlay/i.test(e.name)) found = path.join(videos, e.name)
      })
    })
    if (found && lib.roots.indexOf(found) === -1) {
      lib.roots.push(found)
      saveRoots()
    }
    try { localStorage.setItem(OVERLAY_ADDED_KEY, '1') } catch (error) {}
  }

  // Pasta escolhida na chave de cima (After Effects | Overlays…).
  function currentRoot() {
    var saved = null
    try { saved = localStorage.getItem(ROOT_SEL_KEY) } catch (error) {}
    var withItems = lib.roots.filter(function (r) { return lib.categories.some(function (c) { return c.root === r }) })
    if (saved && withItems.indexOf(saved) !== -1) return saved
    return withItems[0] || null
  }

  function rootCategories() {
    var root = currentRoot()
    return lib.categories.filter(function (c) { return !root || c.root === root })
  }

  function rootLabel(root) {
    return cleanName(path.basename(root))
  }

  function findCategory(name) {
    return lib.categories.filter(function (c) { return c.name === name })[0]
  }

  function currentItems() {
    var query = lib.query.trim().toLowerCase()
    var onlyFavorites = !query && lib.category === FAVORITES
    var items = []
    rootCategories().forEach(function (category) {
      if (!query && !onlyFavorites && lib.category !== ALL && category.name !== lib.category) return
      category.items.forEach(function (item) {
        if (onlyFavorites && !lib.favorites[item.file]) return
        if (!query && lib.group && category.name === lib.category && item.group !== lib.group) return
        var haystack = (category.name + ' ' + item.group + ' ' + item.name).toLowerCase()
        if (!query || query.split(/\s+/).every(function (part) { return haystack.indexOf(part) !== -1 })) {
          items.push({ name: item.name, file: item.file, group: item.group, category: category.name, template: !!item.template })
        }
      })
    })
    return items
  }

  // ---------- Miniaturas (ffmpeg) ----------
  var tools = null

  function findTools() {
    if (tools) return tools
    var exe = process.platform === 'win32' ? '.exe' : ''
    var dirs = []
    if (process.env.SRTX_FFMPEG) dirs.push(path.dirname(process.env.SRTX_FFMPEG))
    if (process.platform === 'darwin') dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin')
    if (process.platform === 'win32') {
      dirs.push(path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links'), 'C:\\ffmpeg\\bin', path.join(process.env.ProgramFiles || '', 'ffmpeg', 'bin'))
    }
    String(process.env.PATH || '').split(path.delimiter).forEach(function (d) { if (d) dirs.push(d) })
    var ffmpeg = ''
    for (var i = 0; i < dirs.length; i++) {
      if (exists(path.join(dirs[i], 'ffmpeg' + exe))) { ffmpeg = path.join(dirs[i], 'ffmpeg' + exe); break }
    }
    tools = { ffmpeg: ffmpeg }
    return tools
  }

  function cacheDir() {
    var dir = path.join(userDataDir(), 'SRTX', 'asset-thumbs')
    try { fs.mkdirSync(dir, { recursive: true }) } catch (error) {}
    return dir
  }

  var metaIndex = null
  var metaDirty = false

  function loadMetaIndex() {
    if (metaIndex) return metaIndex
    try { metaIndex = JSON.parse(fs.readFileSync(path.join(cacheDir(), 'index.json'), 'utf8')) } catch (error) { metaIndex = {} }
    return metaIndex
  }

  function flushMetaIndex() {
    if (!metaDirty) return
    metaDirty = false
    try { fs.writeFileSync(path.join(cacheDir(), 'index.json'), JSON.stringify(metaIndex)) } catch (error) {}
  }

  function keyFor(file) {
    var stat
    try { stat = fs.statSync(file) } catch (error) { return null }
    return crypto.createHash('sha1').update('v4|' + file + '|' + stat.size + '|' + Math.round(stat.mtimeMs)).digest('hex')
  }

  function pngSize(file) {
    try {
      var buffer = fs.readFileSync(file)
      if (buffer.length > 24 && buffer.toString('ascii', 1, 4) === 'PNG') return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
    } catch (error) {}
    return null
  }

  function templateMeta(file) {
    var base = file.replace(/\.prproj$/i, '')
    var info = null
    try { info = JSON.parse(fs.readFileSync(base + SIDECAR, 'utf8')) } catch (error) {}
    if (!info) return null
    var thumb = exists(base + '.png') ? base + '.png' : null
    // Quadro quase de uma cor só (só camadas de ajuste naquele ponto) não serve de miniatura.
    try { if (thumb && fs.statSync(thumb).size < 25000) thumb = null } catch (error) { thumb = null }
    var size = thumb ? pngSize(thumb) : null
    var meta = {
      template: true,
      sequenceId: info.sequenceId,
      duration: Number(info.duration) || 0,
      videoTracks: Number(info.videoTracks) || 0,
      audioTracks: Number(info.audioTracks) || 0,
      clips: Number(info.clips) || 0,
      frames: 1,
      width: size ? size.width : 9,
      height: size ? size.height : 16,
      sprite: thumb ? path.basename(thumb) : null,
      spritePath: thumb
    }
    lib.meta[file] = meta
    return meta
  }

  function cachedMeta(file) {
    if (lib.meta[file]) return lib.meta[file]
    if (TEMPLATE.test(file)) return templateMeta(file)
    var key = keyFor(file)
    if (!key) return null
    var meta = loadMetaIndex()[key]
    if (meta && (!meta.sprite || exists(path.join(cacheDir(), meta.sprite)))) {
      lib.meta[file] = meta
      return meta
    }
    return null
  }

  function run(command, args) {
    return new Promise(function (resolve) {
      childProcess.execFile(command, args, { windowsHide: true, maxBuffer: 4 * 1024 * 1024, timeout: 60000 }, function (error, stdout, stderr) {
        resolve({ error: error, stderr: String(stderr || '') })
      })
    })
  }

  // Lê duração, tamanho e se há áudio a partir do relatório do próprio ffmpeg.
  function parseInfo(text) {
    var info = { duration: 0, width: 0, height: 0, audio: false }
    var d = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(text)
    if (d) info.duration = Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3])
    var v = /Stream #[^\n]*Video:[^\n]*?\b(\d{2,5})x(\d{2,5})\b/.exec(text)
    if (v) { info.width = Number(v[1]); info.height = Number(v[2]) }
    info.audio = /Stream #[^\n]*Audio:/.test(text)
    info.alpha = /Stream #[^\n]*Video:[^\n]*\b(argb|rgba|bgra|abgr|yuva\w*|gbrap\w*|ya8|ya16\w*|rgba64\w*|pal8)\b/.test(text)
    return info
  }

  // Arquivos com transparência costumam ter um elemento pequeno numa tela 1080x1920.
  // Mede a área ocupada em todos os quadros (alpha > 0) para a miniatura mostrar só ela.
  function contentBox(ffmpeg, file, info) {
    if (!info.alpha) return Promise.resolve(null)
    var args = ['-hide_banner', '-i', file, '-vf', 'alphaextract,cropdetect=limit=8:round=2:reset=0:skip=0', '-f', 'null', '-']
    return run(ffmpeg, args).then(function (result) {
      var all = result.stderr.match(/crop=(\d+):(\d+):(\d+):(\d+)/g)
      if (!all || !all.length) return null
      var m = /crop=(\d+):(\d+):(\d+):(\d+)/.exec(all[all.length - 1])
      var box = { w: Number(m[1]), h: Number(m[2]), x: Number(m[3]), y: Number(m[4]) }
      if (!(box.w > 0 && box.h > 0) || !info.width || !info.height) return null
      // Margem de 8% e no máximo a tela inteira.
      var padX = Math.round(box.w * 0.08)
      var padY = Math.round(box.h * 0.08)
      var x = Math.max(0, box.x - padX)
      var y = Math.max(0, box.y - padY)
      var w = Math.min(info.width - x, box.w + 2 * padX)
      var h = Math.min(info.height - y, box.h + 2 * padY)
      if (w >= info.width * 0.95 && h >= info.height * 0.95) return null
      return { w: w - (w % 2), h: h - (h % 2), x: x, y: y }
    })
  }

  function buildMeta(file) {
    var ffmpeg = findTools().ffmpeg
    var key = keyFor(file)
    if (!ffmpeg || !key) return Promise.resolve(null)
    return run(ffmpeg, ['-hide_banner', '-i', file]).then(function (probe) {
      var info = parseInfo(probe.stderr)
      return contentBox(ffmpeg, file, info).then(function (box) { return { info: info, box: box } })
    }).then(function (probed) {
      var info = probed.info
      var box = probed.box
      var still = STILL.test(file) || !(info.duration > 0.05)
      var frames = still ? 1 : FRAMES
      var sprite = key + '.png'
      var out = path.join(cacheDir(), sprite)
      var crop = box ? 'crop=' + box.w + ':' + box.h + ':' + box.x + ':' + box.y + ',' : ''
      var scale = crop + "scale='if(gte(iw,ih),min(" + THUMB + ",iw),-2)':'if(gte(iw,ih),-2,min(" + THUMB + ",ih))'"
      var filters = still ? scale : 'fps=' + ((frames + 0.5) / info.duration).toFixed(4) + ',' + scale + ',format=rgba,tile=' + frames + 'x1:color=0x00000000'
      var args = ['-hide_banner', '-v', 'error', '-y', '-i', file, '-vf', filters, '-frames:v', '1', '-pix_fmt', 'rgba', out]
      return run(ffmpeg, args).then(function (result) {
        var meta = {
          duration: still ? 0 : info.duration,
          width: box ? box.w : info.width,
          height: box ? box.h : info.height,
          srcWidth: info.width,
          srcHeight: info.height,
          audio: info.audio,
          frames: frames,
          sprite: !result.error && exists(out) ? sprite : null
        }
        loadMetaIndex()[key] = meta
        metaDirty = true
        lib.meta[file] = meta
        return meta
      })
    })
  }

  var queue = []
  var queued = {}
  var running = 0
  var flushTimer = null

  function enqueue(file, front) {
    if (!file || lib.meta[file] || queued[file]) return
    if (cachedMeta(file)) return applyMeta(file)
    if (TEMPLATE.test(file)) return
    queued[file] = true
    if (front) queue.unshift(file)
    else queue.push(file)
    pump()
  }

  function pump() {
    while (running < 2 && queue.length) {
      var file = queue.shift()
      running++
      buildMeta(file).then(done(file), done(file))
    }
  }

  function done(file) {
    return function () {
      running--
      delete queued[file]
      applyMeta(file)
      clearTimeout(flushTimer)
      flushTimer = setTimeout(flushMetaIndex, 800)
      pump()
    }
  }

  function fileUrl(file) {
    return 'file:///' + file.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:')
  }

  function formatDuration(seconds) {
    if (!(seconds > 0)) return ''
    var s = Math.round(seconds * 10) / 10
    return s < 60 ? s.toFixed(1) + 's' : Math.floor(s / 60) + ':' + ('0' + Math.floor(s % 60)).slice(-2)
  }

  function cardFor(file) {
    var cards = document.querySelectorAll('.asset-card')
    for (var i = 0; i < cards.length; i++) if (cards[i].dataset.file === file) return cards[i]
    return null
  }

  function setFrame(frame, meta, index) {
    var n = meta.frames || 1
    frame.style.backgroundPosition = n > 1 ? (index / (n - 1)) * 100 + '% 0' : 'center'
  }

  function applyMeta(file) {
    var card = cardFor(file)
    var meta = lib.meta[file]
    if (!card || !meta) return
    var frame = card.querySelector('.asset-frame')
    var len = card.querySelector('.asset-len')
    card.classList.remove('is-loading')
    if (len) len.textContent = formatDuration(meta.duration)
    if (!meta.sprite) {
      card.classList.add('no-thumb')
      return
    }
    var ratio = meta.width && meta.height ? meta.width / meta.height : 9 / 16
    frame.style.aspectRatio = String(ratio)
    frame.style[ratio >= 1 ? 'width' : 'height'] = '100%'
    frame.style.backgroundImage = 'url("' + fileUrl(meta.spritePath || path.join(cacheDir(), meta.sprite)) + '")'
    frame.style.backgroundSize = (meta.frames || 1) * 100 + '% 100%'
    setFrame(frame, meta, Math.floor(((meta.frames || 1) - 1) / 2))
  }

  // Miniatura animada: passa pelos quadros enquanto o mouse está em cima.
  var hoverTimer = null

  function startHover(card) {
    stopHover()
    var meta = lib.meta[card.dataset.file]
    if (!meta || !meta.sprite || meta.frames < 2) return
    var frame = card.querySelector('.asset-frame')
    var index = 0
    var step = Math.max(70, Math.min(260, (meta.duration * 1000) / meta.frames))
    setFrame(frame, meta, 0)
    hoverTimer = { card: card, id: setInterval(function () {
      index = (index + 1) % meta.frames
      setFrame(frame, meta, index)
    }, step) }
  }

  function stopHover() {
    if (!hoverTimer) return
    clearInterval(hoverTimer.id)
    var meta = lib.meta[hoverTimer.card.dataset.file]
    if (meta) setFrame(hoverTimer.card.querySelector('.asset-frame'), meta, Math.floor((meta.frames - 1) / 2))
    hoverTimer = null
  }

  var observer = null

  function observe(card) {
    if (!('IntersectionObserver' in window)) return enqueue(card.dataset.file)
    if (!observer) {
      observer = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            observer.unobserve(entry.target)
            enqueue(entry.target.dataset.file, true)
          }
        })
      }, { root: $('body'), rootMargin: '200px' })
    }
    observer.observe(card)
  }

  // ---------- Inserir na timeline ----------
  // ⌘C/⌘V (Ctrl no Windows) no Premiere, com a timeline em foco (Shift+3).
  function premiereKeys(letter) {
    return new Promise(function (resolve, reject) {
      var done = function (error, stdout, stderr) {
        if (!error) return resolve()
        var text = String(stderr || error.message || '')
        if (/1002|1743|permiss|not allowed|assistive/i.test(text)) {
          return reject(new Error('O Mac bloqueou o atalho. Ligue o Premiere em Ajustes do Sistema → Privacidade e Segurança → Acessibilidade.'))
        }
        reject(new Error('Não consegui mandar o atalho para o Premiere: ' + text.slice(0, 160)))
      }
      if (process.platform === 'darwin') {
        var ev = 'tell application "System Events" to '
        childProcess.execFile('osascript', [
          '-e', ev + 'set frontmost of (first process whose name starts with "Adobe Premiere Pro") to true',
          '-e', 'delay 0.15',
          '-e', ev + 'keystroke "3" using {shift down}',
          '-e', 'delay 0.25',
          '-e', ev + 'keystroke "' + letter + '" using {command down}'
        ], { timeout: 15000 }, done)
      } else if (process.platform === 'win32') {
        var ps = "$w=New-Object -ComObject wscript.shell; $null=$w.AppActivate('Adobe Premiere Pro'); Start-Sleep -m 150; $w.SendKeys('+3'); Start-Sleep -m 250; $w.SendKeys('^" + letter + "')"
        childProcess.execFile('powershell', ['-NoProfile', '-Command', ps], { timeout: 15000, windowsHide: true }, done)
      } else {
        reject(new Error('Sistema não suportado para colar modelos'))
      }
    })
  }

  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms) }) }

  var inserting = false

  // ⌘C na cópia do modelo e ⌘V na agulha. Se nada colar (o Premiere às vezes ainda
  // está abrindo a sequência), tenta mais uma vez com mais calma. No fim apaga a cópia.
  function pasteJob(job, duration) {
    var attempt = function (n) {
      var slow = n > 0 ? 2 : 1
      return wait(700 * slow).then(function () {
        return premiereKeys('c')
      }).then(function () {
        return wait(450 * slow)
      }).then(function () {
        return host.evalHost('srtx_openForPaste', [job.target, job.at])
      }).then(function () {
        return wait(600 * slow)
      }).then(function () {
        return premiereKeys('v')
      }).then(function () {
        return wait(1100 * slow)
      }).then(function () {
        return host.evalHost('srtx_countPasted', [job.target, job.at, job.videoBase, job.audioBase, duration])
      }).then(function (result) {
        if (result.pasted || n > 0) return result
        return host.evalHost('srtx_reselectTemplate', [job.template]).then(function () { return attempt(n + 1) })
      })
    }
    var finish = function () {
      return host.evalHost('srtx_finishTemplate', [job.template, job.target, job.at, job.videoBase, job.audioBase, duration])
    }
    return attempt(0).then(function (result) {
      return finish().then(function () {
        if (!result.pasted) throw new Error('Não colou. Clique uma vez na timeline e tente de novo.')
        return result
      })
    }, function (error) {
      return finish().catch(function () {}).then(function () { throw error })
    })
  }

  function insertTemplate(item) {
    var meta = cachedMeta(item.file)
    if (!meta || !meta.sequenceId) return notify('Este modelo está sem as informações (.srtx.json). Salve de novo.', 'error')
    if (inserting) return
    inserting = true
    notify('Colando “' + item.name + '”…', 'ok')
    var job = null
    host.evalHost('srtx_prepareTemplate', [item.file, meta.sequenceId, meta.videoTracks, meta.audioTracks, meta.duration]).then(function (result) {
      job = result
      return pasteJob(job, meta.duration)
    }).then(function (result) {
      var where = (meta.videoTracks ? 'V' + (job.videoBase + 1) : '') + (meta.videoTracks && meta.audioTracks ? ' e ' : '') + (meta.audioTracks ? 'A' + (job.audioBase + 1) : '')
      notify('“' + item.name + '” colado na agulha (' + result.pasted + (result.pasted === 1 ? ' clipe' : ' clipes') + ', a partir da ' + where + ').', 'ok')
    }).catch(function (error) {
      notify(error.message, 'error')
    }).then(function () {
      inserting = false
    })
  }

  function insert(item) {
    if (!host.available) return notify('Demonstração: no Premiere, o arquivo entra na agulha da timeline.', 'ok')
    if (item.template) return insertTemplate(item)
    var mode = categoryMode(findCategory(item.category))
    if (mode === 'tela' || mode === 'adicao') return insertOverlay(item, mode)
    var track = Number($('asset-track').value)
    var ready = lib.meta[item.file] ? Promise.resolve(lib.meta[item.file]) : buildMeta(item.file)
    ready.then(function (meta) {
      meta = meta || {}
      return host.evalHost('srtx_insertAsset', [item.file, track, meta.duration || 0, !!meta.audio])
    }).then(function (result) {
      notify('“' + item.name + '” inserido em V' + result.track + (result.created ? ' (trilha nova)' : '') + '.', 'ok')
    }).catch(function (error) {
      notify(error.message, 'error')
    })
  }

  function insertOverlay(item, mode) {
    var ready = lib.meta[item.file] ? Promise.resolve(lib.meta[item.file]) : buildMeta(item.file)
    ready.then(function (meta) {
      meta = meta || {}
      return host.evalHost('srtx_insertOverlay', [item.file, mode, meta.duration || 0, !!meta.audio, meta.srcWidth || 0, meta.srcHeight || 0])
    }).then(function (r) {
      var how = r.fromSelection ? 'do tamanho da seleção' : 'na agulha'
      var extra = r.tooShort ? ' O arquivo é mais curto que a seleção: ficou até onde ele vai.' : ''
      notify('“' + item.name + '” como overlay (' + (mode === 'tela' ? 'Tela' : 'Adição') + ') na V' + r.track + ', ' + how + '.' + extra, r.tooShort ? 'error' : 'ok')
    }).catch(function (error) {
      notify(error.message, 'error')
    })
  }

  function toggleFavorite(item) {
    if (lib.favorites[item.file]) delete lib.favorites[item.file]
    else lib.favorites[item.file] = true
    saveSet(FAVORITES_KEY, lib.favorites)
    renderCategories()
    if (lib.category === FAVORITES) renderGrid()
    else {
      var card = cardFor(item.file)
      if (card) card.querySelector('.asset-star').classList.toggle('is-on', !!lib.favorites[item.file])
    }
  }

  // ---------- Adicionar modelos novos ----------
  function pickFiles() {
    var cepFs = window.cep && window.cep.fs
    if (!cepFs || !cepFs.showOpenDialogEx) return notify('Abra o painel dentro do Premiere para adicionar arquivos.', 'error')
    var result = cepFs.showOpenDialogEx(true, false, 'Escolha as animações para guardar na biblioteca', '', ['mov', 'mp4', 'm4v', 'mxf', 'webm', 'png', 'jpg', 'jpeg', 'gif'])
    if (!result || result.err || !result.data || !result.data.length) return
    var category = lib.category !== ALL && lib.category !== FAVORITES ? lib.category : (lib.categories[0] ? lib.categories[0].name : '')
    lib.adding = { files: result.data, category: category }
    lib.managing = false
    renderPanels()
  }

  // Salvar os clipes selecionados na timeline como modelo (com efeitos e áudio).
  function startSaveSelection() {
    if (!host.available) return notify('Abra o painel dentro do Premiere para salvar modelos.', 'error')
    var preferred = findCategory('Modelos') ? 'Modelos' : '__new__'
    if (lib.category !== ALL && lib.category !== FAVORITES && findCategory(lib.category)) preferred = lib.category
    lib.adding = { mode: 'selection', files: [], category: preferred }
    lib.managing = false
    renderPanels()
    if (preferred === '__new__') $('asset-new-cat').value = 'Modelos'
    $('asset-sel-name').value = ''
    $('asset-sel-name').focus()
  }

  function safeFileName(name) {
    return String(name).replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80)
  }

  function saveSelection(target) {
    var name = safeFileName($('asset-sel-name').value)
    if (!name) return notify('Dê um nome para o modelo.', 'error')
    try { fs.mkdirSync(target, { recursive: true }) } catch (error) {}
    var prproj = freeName(target, name + '.prproj')
    var base = prproj.replace(/\.prproj$/i, '')
    var button = $('asset-add-save')
    button.disabled = true
    notify('Salvando o modelo…', 'ok')
    host.evalHost('srtx_saveSelection', [prproj, base]).then(function (info) {
      // O Premiere grava o quadro como "<nome>.png" (às vezes "<nome>.png.png").
      if (!exists(base + '.png') && exists(base + '.png.png')) {
        try { fs.renameSync(base + '.png.png', base + '.png') } catch (error) {}
      }
      var sidecar = {
        sequenceId: info.sequenceId,
        duration: info.duration,
        videoTracks: info.videoTracks,
        audioTracks: info.audioTracks,
        clips: info.clips,
        savedAt: new Date().toISOString()
      }
      fs.writeFileSync(base + SIDECAR, JSON.stringify(sidecar, null, 2))
      lib.adding = null
      scan()
      render()
      notify('Modelo “' + path.basename(base) + '” salvo com ' + info.clips + (info.clips === 1 ? ' clipe.' : ' clipes.'), 'ok')
    }).catch(function (error) {
      notify(error.message, 'error')
    }).then(function () {
      button.disabled = false
    })
  }

  function freeName(dir, name) {
    var ext = path.extname(name)
    var base = name.slice(0, name.length - ext.length)
    var candidate = name
    for (var n = 2; exists(path.join(dir, candidate)); n++) candidate = base + ' (' + n + ')' + ext
    return path.join(dir, candidate)
  }

  function nextCategoryDir(root, name) {
    var max = 0
    listDir(root).forEach(function (entry) {
      var m = /^(\d+)\s*\./.exec(entry.name)
      if (entry.isDirectory() && m) max = Math.max(max, Number(m[1]))
    })
    var safe = name.replace(/[\\/:*?"<>|]/g, '').trim()
    return path.join(root, (max ? max + 1 + '. ' : '') + safe)
  }

  function saveAdding() {
    var adding = lib.adding
    if (!adding) return
    var target
    var newName = ($('asset-new-cat') && $('asset-new-cat').value || '').trim()
    if (adding.category === '__new__') {
      if (!newName) return notify('Dê um nome para a categoria nova.', 'error')
      var existing = findCategory(newName)
      if (existing && adding.mode === 'selection') return saveSelection(existing.mediaDir)
      if (!lib.roots[0]) return notify('Escolha primeiro uma pasta da biblioteca em “Pastas…”.', 'error')
      target = path.join(nextCategoryDir(lib.roots[0], newName), 'Uploads')
    } else {
      var category = findCategory(adding.category)
      if (!category) return notify('Escolha uma categoria.', 'error')
      target = category.mediaDir
    }
    if (adding.mode === 'selection') return saveSelection(target)
    var copied = 0
    var failed = []
    try { fs.mkdirSync(target, { recursive: true }) } catch (error) {}
    adding.files.forEach(function (source) {
      try {
        var dest = freeName(target, path.basename(source))
        fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL)
        copied++
      } catch (error) {
        failed.push(path.basename(source))
      }
    })
    lib.adding = null
    scan()
    render()
    if (failed.length) notify('Copiei ' + copied + '. Não consegui copiar: ' + failed.join(', ') + '.', 'error')
    else notify(copied + (copied === 1 ? ' arquivo guardado' : ' arquivos guardados') + ' na biblioteca.', 'ok')
  }

  // ---------- Pastas da biblioteca ----------
  function addRoot() {
    var cepFs = window.cep && window.cep.fs
    if (!cepFs || !cepFs.showOpenDialogEx) return notify('Abra o painel dentro do Premiere para escolher a pasta.', 'error')
    var result = cepFs.showOpenDialogEx(false, true, 'Pasta com as suas animações', lib.roots[0] || '')
    if (result && !result.err && result.data && result.data.length) {
      var dir = result.data[0]
      if (lib.roots.indexOf(dir) === -1) lib.roots.push(dir)
      saveRoots()
      scan()
      render()
    }
  }

  function removeRoot(dir) {
    lib.roots = lib.roots.filter(function (r) { return r !== dir })
    saveRoots()
    scan()
    render()
  }

  // ---------- Render ----------
  function renderCategories() {
    var box = $('asset-cats')
    box.innerHTML = ''
    var shown = rootCategories()
    var hasFavorites = shown.some(function (c) { return c.items.some(function (i) { return lib.favorites[i.file] }) })
    if (lib.category !== ALL && lib.category !== FAVORITES && !shown.some(function (c) { return c.name === lib.category })) lib.category = ALL
    renderRootToggle()
    if (lib.category === FAVORITES && !hasFavorites) lib.category = ALL
    // Menu lateral: Favoritos, Tudo e as categorias agrupadas pela pasta da biblioteca;
    // "Money Numbers · Girowin" vira o grupo "Money Numbers" com "Girowin" embaixo.
    var addItem = function (name, label, count, sub) {
      var item = document.createElement('button')
      item.type = 'button'
      item.className = 'side-item' + (sub ? ' is-sub' : '') + (name === lib.category && !lib.query ? ' is-on' : '')
      item.title = name
      var text = document.createElement('span')
      text.textContent = label
      item.appendChild(text)
      if (count !== null) {
        var n = document.createElement('span')
        n.className = 'side-count'
        n.textContent = count
        item.appendChild(n)
      }
      item.addEventListener('click', function () {
        lib.category = name
        lib.group = null
        lib.query = ''
        $('asset-search').value = ''
        render()
        $('body').scrollTop = 0
      })
      box.appendChild(item)
    }
    var addHead = function (cls, text) {
      var head = document.createElement('div')
      head.className = cls
      head.textContent = text
      box.appendChild(head)
    }
    if (hasFavorites) addItem(FAVORITES, '★ Favoritos', null, false)
    addItem(ALL, 'Tudo', shown.reduce(function (a, c) { return a + c.items.length }, 0), false)
    var lastGroup = null
    shown.forEach(function (c) {
      var parts = c.name.split(' · ')
      if (parts.length > 1) {
        if (parts[0] !== lastGroup) {
          lastGroup = parts[0]
          addHead('side-group', parts[0])
        }
        addItem(c.name, parts.slice(1).join(' · '), c.items.length, true)
      } else {
        lastGroup = null
        addItem(c.name, c.name, c.items.length, false)
      }
    })

    var modeBox = $('asset-mode')
    var selected = !lib.query && findCategory(lib.category)
    modeBox.hidden = !selected || !host.available && !selected
    modeBox.innerHTML = ''
    if (selected) {
      var label = document.createElement('span')
      label.className = 'asset-mode-label'
      label.textContent = 'Inserir:'
      modeBox.appendChild(label)
      var current = categoryMode(selected)
      MODES.forEach(function (m) {
        var b = document.createElement('button')
        b.type = 'button'
        b.className = 'chip-filter small' + (current === m[0] ? ' is-on' : '')
        b.textContent = m[1]
        b.title = m[0] === 'normal' ? 'Na agulha, com a duração do arquivo' : 'Do tamanho da seleção (ou In/Out), acima de tudo, cobrindo o quadro, com modo ' + (m[0] === 'tela' ? 'Tela' : 'Adição')
        b.addEventListener('click', function () {
          setCategoryMode(selected, m[0])
          renderCategories()
          renderGrid()
        })
        modeBox.appendChild(b)
      })
    }

    var groupsBox = $('asset-groups')
    groupsBox.innerHTML = ''
    var category = !lib.query && findCategory(lib.category)
    groupsBox.hidden = !category || category.groups.length < 2
    if (groupsBox.hidden) return
    ;[null].concat(category.groups).forEach(function (group) {
      var chip = document.createElement('button')
      chip.type = 'button'
      chip.className = 'chip-filter small' + (group === lib.group ? ' is-on' : '')
      chip.textContent = group || 'Todos'
      chip.addEventListener('click', function () {
        lib.group = group
        render()
      })
      groupsBox.appendChild(chip)
    })
  }

  function renderRootToggle() {
    var box = $('asset-root-toggle')
    box.innerHTML = ''
    var roots = lib.roots.filter(function (r) { return lib.categories.some(function (c) { return c.root === r }) })
    box.hidden = roots.length < 2
    var current = currentRoot()
    roots.forEach(function (root) {
      var b = document.createElement('button')
      b.type = 'button'
      b.textContent = rootLabel(root)
      b.title = root
      b.classList.toggle('is-on', root === current)
      b.addEventListener('click', function () {
        if (root === current) return
        try { localStorage.setItem(ROOT_SEL_KEY, root) } catch (error) {}
        lib.category = ALL
        lib.group = null
        render()
        $('body').scrollTop = 0
      })
      box.appendChild(b)
    })
  }

  function renderGrid() {
    stopHover()
    if (observer) observer.disconnect()
    var grid = $('asset-grid')
    grid.innerHTML = ''
    var empty = $('asset-empty')
    var items = currentItems()
    if (!lib.categories.length) {
      empty.hidden = false
      empty.textContent = lib.roots.length
        ? 'Nenhuma animação encontrada nas pastas escolhidas.'
        : 'Escolha a pasta das suas animações em “Pastas…”.'
      return
    }
    empty.hidden = items.length > 0
    empty.textContent = lib.query ? 'Nada encontrado para “' + lib.query + '”.' : 'Nada aqui ainda.'
    var showCategory = !!lib.query || lib.category === ALL || lib.category === FAVORITES
    var fragment = document.createDocumentFragment()
    items.forEach(function (item) {
      var card = document.createElement('li')
      card.className = 'asset-card is-loading' + (item.template ? ' is-template' : '')
      card.dataset.file = item.file
      card.title = item.name + '\nClique duplo ou + para inserir na agulha'

      var thumb = document.createElement('div')
      thumb.className = 'asset-thumb'
      var frame = document.createElement('div')
      frame.className = 'asset-frame'
      thumb.appendChild(frame)
      var placeholder = document.createElement('span')
      placeholder.className = 'asset-ph'
      placeholder.textContent = item.template ? 'MODELO' : STILL.test(item.file) ? 'IMG' : (/\.([^.\\/]+)$/.exec(item.file) || ['', ''])[1].toUpperCase()
      thumb.appendChild(placeholder)

      var len = document.createElement('span')
      len.className = 'asset-len'
      thumb.appendChild(len)

      var star = document.createElement('button')
      star.type = 'button'
      star.className = 'asset-star' + (lib.favorites[item.file] ? ' is-on' : '')
      star.title = 'Favoritar'
      star.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.2l1.75 3.55 3.92.57-2.84 2.77.67 3.9L8 11.15 4.5 13l.67-3.9L2.33 6.32l3.92-.57z"/></svg>'
      star.addEventListener('click', function (event) { event.stopPropagation(); toggleFavorite(item) })
      thumb.appendChild(star)

      var add = document.createElement('button')
      add.type = 'button'
      add.className = 'asset-add'
      add.title = 'Inserir na agulha'
      add.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg>'
      add.addEventListener('click', function (event) { event.stopPropagation(); insert(item) })
      thumb.appendChild(add)

      var cardMode = item.template ? 'normal' : categoryMode(findCategory(item.category))
      if (cardMode !== 'normal') {
        var badge = document.createElement('span')
        badge.className = 'asset-badge'
        badge.textContent = cardMode === 'tela' ? 'TELA' : 'ADIÇÃO'
        thumb.appendChild(badge)
        card.title = item.name + '\nOverlay (' + (cardMode === 'tela' ? 'Tela' : 'Adição') + '): do tamanho da seleção\nClique duplo ou + para inserir'
      }
      var name = document.createElement('span')
      name.className = 'asset-name'
      name.textContent = item.name
      var sub = document.createElement('span')
      sub.className = 'asset-sub'
      sub.textContent = showCategory ? item.category + (item.group ? ' · ' + item.group : '') : item.group
      if (item.template) {
        var tm = cachedMeta(item.file)
        var clips = tm && tm.clips ? tm.clips + (tm.clips === 1 ? ' clipe' : ' clipes') : 'Modelo'
        sub.textContent = clips + (sub.textContent ? ' · ' + sub.textContent : '')
        card.title = item.name + '\nModelo do Premiere (efeitos e áudio juntos)\nClique duplo ou + para colar na agulha'
      }

      card.appendChild(thumb)
      card.appendChild(name)
      if (sub.textContent) card.appendChild(sub)
      card.addEventListener('mouseenter', function () { startHover(card) })
      card.addEventListener('mouseleave', stopHover)
      card.addEventListener('dblclick', function () { insert(item) })
      fragment.appendChild(card)
    })
    grid.appendChild(fragment)
    if (!fs) return
    Array.prototype.forEach.call(grid.children, function (card) {
      if (cachedMeta(card.dataset.file)) applyMeta(card.dataset.file)
      else observe(card)
    })
    if (!findTools().ffmpeg && items.length) {
      empty.hidden = false
      empty.textContent = 'Sem ffmpeg instalado: as miniaturas não aparecem, mas inserir funciona.'
    }
  }

  function renderPanels() {
    var manage = $('asset-manage')
    manage.hidden = !lib.managing
    if (lib.managing) {
      var list = $('asset-roots')
      list.innerHTML = ''
      lib.roots.forEach(function (dir) {
        var li = document.createElement('li')
        var label = document.createElement('span')
        label.className = 'asset-root-path'
        label.textContent = dir
        label.title = dir
        var remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'ghost small'
        remove.textContent = 'Tirar'
        remove.title = 'Tirar da biblioteca (não apaga nada)'
        remove.addEventListener('click', function () { removeRoot(dir) })
        li.appendChild(label)
        li.appendChild(remove)
        list.appendChild(li)
      })
      if (!lib.roots.length) {
        var none = document.createElement('li')
        none.className = 'asset-root-none'
        none.textContent = 'Nenhuma pasta ainda.'
        list.appendChild(none)
      }
    }

    var addBox = $('asset-adding')
    addBox.hidden = !lib.adding
    if (!lib.adding) return
    var selection = lib.adding.mode === 'selection'
    var count = lib.adding.files.length
    $('asset-adding-title').textContent = selection
      ? 'Os clipes selecionados na timeline viram um modelo, com efeitos, camadas de ajuste e áudio.'
      : count === 1 ? path.basename(lib.adding.files[0]) : count + ' arquivos'
    $('asset-sel-name-row').hidden = !selection
    $('asset-adding-hint').textContent = selection
      ? 'Ao inserir, os clipes entram na agulha em trilhas livres acima da V1 e da A1.'
      : 'O arquivo é copiado para a pasta da categoria. Nada é sobrescrito.'
    var select = $('asset-add-cat')
    select.innerHTML = ''
    lib.categories.forEach(function (c) {
      var option = document.createElement('option')
      option.value = c.name
      option.textContent = c.name
      select.appendChild(option)
    })
    var fresh = document.createElement('option')
    fresh.value = '__new__'
    fresh.textContent = 'Nova categoria…'
    select.appendChild(fresh)
    select.value = lib.adding.category || '__new__'
    $('asset-new-cat').hidden = select.value !== '__new__'
  }

  function render() {
    renderCategories()
    renderGrid()
    renderPanels()
  }

  function refreshTracks() {
    var select = $('asset-track')
    var saved = '-1'
    try { saved = localStorage.getItem(TRACK_KEY) || '-1' } catch (error) {}
    var fill = function (count) {
      select.innerHTML = ''
      var auto = document.createElement('option')
      auto.value = '-1'
      auto.textContent = 'Livre (auto)'
      select.appendChild(auto)
      for (var i = 1; i < count; i++) {
        var option = document.createElement('option')
        option.value = String(i)
        option.textContent = 'V' + (i + 1)
        select.appendChild(option)
      }
      select.value = Number(saved) < count ? saved : '-1'
    }
    if (!host.available) return fill(4)
    host.evalHost('srtx_videoTrackCount').then(function (result) { fill(result.count) }).catch(function () { fill(0) })
  }

  function demo() {
    var names = { 'Money Numbers': ['100MIL', '150MIL', '200MIL', '500MIL'], Names: ['André', 'JuanOrtega'], Objects: ['Hamburguesa', 'globos'] }
    lib.categories = Object.keys(names).map(function (name) {
      return { name: name, order: name, dir: '', mediaDir: '', root: '', groups: [], items: names[name].map(function (n) { return { name: n, file: '/demo/' + name + '/' + n + '.mov', group: '' } }) }
    })
  }

  function show() {
    if (!lib.loaded) {
      lib.loaded = true
      if (host.available) {
        lib.roots = loadRoots()
        if (lib.roots.length && !localStorage.getItem(ROOTS_KEY)) saveRoots()
        addOverlayRoot()
        scan()
      } else {
        demo()
      }
    }
    refreshTracks()
    render()
  }

  function hide() {
    stopHover()
    flushMetaIndex()
  }

  function bind() {
    $('asset-search').addEventListener('input', function () {
      lib.query = this.value
      renderCategories()
      renderGrid()
    })
    $('asset-track').addEventListener('change', function () {
      try { localStorage.setItem(TRACK_KEY, this.value) } catch (error) {}
    })
    $('asset-folders').addEventListener('click', function () {
      lib.managing = !lib.managing
      lib.adding = null
      renderPanels()
    })
    $('asset-root-add').addEventListener('click', addRoot)
    $('asset-rescan').addEventListener('click', function () {
      scan()
      render()
      notify('Biblioteca atualizada.', 'ok')
    })
    $('asset-add').addEventListener('click', pickFiles)
    $('asset-save-sel').addEventListener('click', startSaveSelection)
    $('asset-sel-name').addEventListener('keydown', function (event) { if (event.key === 'Enter') saveAdding() })
    $('asset-add-cat').addEventListener('change', function () {
      if (lib.adding) lib.adding.category = this.value
      $('asset-new-cat').hidden = this.value !== '__new__'
      if (this.value === '__new__') $('asset-new-cat').focus()
    })
    $('asset-add-save').addEventListener('click', saveAdding)
    $('asset-add-cancel').addEventListener('click', function () {
      lib.adding = null
      renderPanels()
    })
    window.addEventListener('beforeunload', flushMetaIndex)
  }

  bind()
  window.SRTXAssets = { show: show, hide: hide, rescan: function () { scan(); render() }, premiereKeys: premiereKeys, pasteJob: pasteJob, ffmpegPath: function () { return findTools().ffmpeg } }
})()
