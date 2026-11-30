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
 * tocam no navegador do painel) e ficam em cache em <dados do usuário>/SRTX/asset-thumbs.
 *
 * O mesmo código monta duas abas (D-035): Biblioteca (prefixo "asset") e Transições
 * (prefixo "trans"). Na de Transições, o item entra com o PICO (o momento do corte)
 * exatamente na agulha, como no Animation Composer; as categorias de transição das
 * pastas da Biblioteca passam a aparecer só lá. */
(function () {
  'use strict'

  // Categoria (ou pasta) de transições: "Transições", "Transitions", "Transiciones"…
  var TRANSITION = /transi[cçt]/i

  function createLibrary(cfg) {
  var isTrans = !!cfg.transitions
  var host = window.SRTXHost
  var fs = host.nodeRequire('fs')
  var path = host.nodeRequire('path')
  var os = host.nodeRequire('os')
  var crypto = host.nodeRequire('crypto')
  var childProcess = host.nodeRequire('child_process')

  var ROOTS_KEY = cfg.key + '.roots'
  var TRACK_KEY = cfg.key + '.track'
  var FAVORITES_KEY = cfg.key + '.favorites'
  var ROOT_SEL_KEY = cfg.key + '.rootSel'
  var MODE_KEY = cfg.key + '.mode' // {pasta da categoria: 'tela' | 'adicao' | 'normal'}
  var OVERLAY_ADDED_KEY = cfg.key + '.overlayRootAdded'
  var VIEW_KEY = cfg.key + '.view' // 'grid' | 'list'
  var ASPECT_KEY = cfg.key + '.aspect' // 'auto' | 'all' | '16x9' | '9x16'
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
    adding: null, // {files: [], category: nome|'' }
    importing: null, // Transições: {found: [...], category: nome} vindo do projeto aberto
    view: loadView(),
    aspect: 'auto',
    seqAspect: null // formato da sequência ativa ('16x9' | '9x16' | null)
  }

  // Os ids do HTML seguem o padrão "asset-…"; na aba Transições viram "trans-…".
  var $ = function (id) {
    if (id === 'body') return document.getElementById(id)
    return document.getElementById(cfg.prefix === 'asset' ? id : id.replace(/^asset-/, cfg.prefix + '-'))
  }

  function loadView() {
    try { return localStorage.getItem(cfg.key + '.view') === 'list' ? 'list' : 'grid' } catch (error) { return 'grid' }
  }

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

  // Pasta padrão: Vídeos/1. After Effects/After Effects dentro do OneDrive
  // (Transições: Vídeos/SRTX/Transições, ao lado do tempos.json da aba Tempo).
  function defaultRoots() {
    if (isTrans) {
      var own = transitionsHome()
      return own && isDir(own) ? [own] : []
    }
    return libraryDefaultRoots()
  }

  function oneDriveVideos() {
    var bases = []
    if (process.env.OneDrive) bases.push(process.env.OneDrive)
    if (process.env.OneDriveConsumer) bases.push(process.env.OneDriveConsumer)
    var cloud = path.join(os.homedir(), 'Library', 'CloudStorage')
    try {
      fs.readdirSync(cloud).forEach(function (name) { if (/^OneDrive/i.test(name)) bases.push(path.join(cloud, name)) })
    } catch (error) {}
    for (var i = 0; i < bases.length; i++) {
      for (var j = 0; j < 2; j++) {
        var videos = path.join(bases[i], j ? 'Vídeos' : 'Videos')
        if (isDir(videos)) return videos
      }
    }
    return null
  }

  // Onde as transições importadas do projeto ficam guardadas.
  function transitionsHome() {
    var videos = oneDriveVideos()
    return videos ? path.join(videos, 'SRTX', 'Transições') : path.join(userDataDir(), 'SRTX', 'Transições')
  }

  function libraryDefaultRoots() {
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
    if (!isTrans) {
      try {
        var config = JSON.parse(fs.readFileSync(path.join(userDataDir(), 'SRTX', 'asset-library.json'), 'utf8'))
        if (config && config.roots && config.roots.length) return config.roots
      } catch (error) {}
    }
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

  // Transições também leem as pastas da Biblioteca, mas só as categorias de transição.
  function scanRoots() {
    var all = lib.roots.slice()
    if (isTrans && cfg.sharedRoots) {
      cfg.sharedRoots().forEach(function (r) { if (all.indexOf(r) === -1) all.push(r) })
    }
    return all
  }

  // A categoria pertence a esta aba? Biblioteca: tudo menos transições; Transições:
  // tudo das próprias pastas + categorias (ou pastas inteiras) com "transi" no nome.
  function belongs(root, categoryName) {
    var transition = TRANSITION.test(path.basename(root)) || (categoryName !== null && TRANSITION.test(categoryName))
    if (!isTrans) return !transition
    return transition || lib.roots.indexOf(root) !== -1
  }

  function scan() {
    var categories = []
    scanRoots().forEach(function (root) {
      if (!isDir(root)) return
      var loose = []
      listDir(root).forEach(function (entry) {
        var full = path.join(root, entry.name)
        if (entry.isDirectory()) {
          if (IGNORE_DIR.test(entry.name)) return
          if (!belongs(root, entry.name)) return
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
      if (loose.length && belongs(root, null)) categories.push({ name: path.basename(root), order: '~' + root, dir: root, mediaDir: root, root: root, groups: [], items: loose.sort(byName) })
    })
    // Mantém a ordem numérica das pastas (1. Money Numbers, 2. Clubs, …).
    // Agrupa por pasta da biblioteca (na ordem em que foram adicionadas) e, dentro de
    // cada uma, segue a numeração das pastas.
    var order = scanRoots()
    categories.sort(function (a, b) {
      var ra = order.indexOf(a.root)
      var rb = order.indexOf(b.root)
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
    var withItems = scanRoots().filter(function (r) { return lib.categories.some(function (c) { return c.root === r }) })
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
    var wantAspect = isTrans ? activeAspect() : null
    var items = []
    rootCategories().forEach(function (category) {
      if (!query && !onlyFavorites && lib.category !== ALL && category.name !== lib.category) return
      category.items.forEach(function (item) {
        if (onlyFavorites && !lib.favorites[item.file]) return
        if (!query && lib.group && category.name === lib.category && item.group !== lib.group) return
        var haystack = (category.name + ' ' + item.group + ' ' + item.name).toLowerCase()
        if (wantAspect && !sameAspect(itemAspect(item, haystack), wantAspect)) return
        if (!query || query.split(/\s+/).every(function (part) { return haystack.indexOf(part) !== -1 })) {
          items.push({ name: item.name, file: item.file, group: item.group, category: category.name, template: !!item.template })
        }
      })
    })
    return items
  }

  // ---------- Formato (Transições) ----------
  // '16x9' (horizontal: 1920x1080, 3840x2160, 1280x720…) ou '9x16' (vertical: 1080x1920…).
  function aspectOf(width, height) {
    var w = Number(width) || 0
    var h = Number(height) || 0
    if (!w || !h) return null
    var r = w / h
    if (Math.abs(r - 16 / 9) < 0.03) return '16x9'
    if (Math.abs(r - 9 / 16) < 0.01) return '9x16'
    return 'other'
  }

  function aspectFromText(text) {
    if (/\b9\s*[x:×]\s*16\b|vertical|stories|reels?|shorts|tiktok/i.test(text)) return '9x16'
    if (/\b16\s*[x:×]\s*9\b|horizontal|widescreen|youtube/i.test(text)) return '16x9'
    return null
  }

  function itemAspect(item, text) {
    var meta = lib.meta[item.file] || (TEMPLATE.test(item.file) ? cachedMeta(item.file) : null)
    if (meta && meta.format) return meta.format
    if (meta && meta.srcWidth) return aspectOf(meta.srcWidth, meta.srcHeight)
    return aspectFromText(text || item.name)
  }

  // Formato desconhecido (miniatura ainda não lida) aparece sempre.
  function sameAspect(aspect, want) {
    return !aspect || aspect === want
  }

  function activeAspect() {
    if (lib.aspect === 'all') return null
    if (lib.aspect === '16x9' || lib.aspect === '9x16') return lib.aspect
    return lib.seqAspect === '16x9' || lib.seqAspect === '9x16' ? lib.seqAspect : null
  }

  function aspectLabel(aspect) {
    return aspect === '16x9' ? '16:9' : aspect === '9x16' ? '9:16' : ''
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
  // Cada aba tem o próprio índice (as Transições guardam também o pico).
  var INDEX_FILE = isTrans ? 'index-transitions.json' : 'index.json'

  function loadMetaIndex() {
    if (metaIndex) return metaIndex
    try { metaIndex = JSON.parse(fs.readFileSync(path.join(cacheDir(), INDEX_FILE), 'utf8')) } catch (error) { metaIndex = {} }
    return metaIndex
  }

  function flushMetaIndex() {
    if (!metaDirty) return
    metaDirty = false
    try { fs.writeFileSync(path.join(cacheDir(), INDEX_FILE), JSON.stringify(metaIndex)) } catch (error) {}
  }

  function keyFor(file) {
    var stat
    try { stat = fs.statSync(file) } catch (error) { return null }
    return crypto.createHash('sha1').update((isTrans ? 't1|' : 'v4|') + file + '|' + stat.size + '|' + Math.round(stat.mtimeMs)).digest('hex')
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
    var frames = Math.max(1, Number(info.frames) || 1)
    var duration = Number(info.duration) || 0
    var meta = {
      template: true,
      sequenceId: info.sequenceId,
      duration: Number(info.duration) || 0,
      videoTracks: Number(info.videoTracks) || 0,
      audioTracks: Number(info.audioTracks) || 0,
      clips: Number(info.clips) || 0,
      frames: thumb ? frames : 1,
      // Tira de quadros: cada quadro tem 1/frames da largura do PNG.
      width: size ? size.width / (thumb ? frames : 1) : 9,
      height: size ? size.height : 16,
      sprite: thumb ? path.basename(thumb) : null,
      spritePath: thumb,
      // Transições: segundos do começo do modelo até o pico (o corte).
      peak: info.peak !== undefined && info.peak !== null ? Number(info.peak) : duration / 2,
      format: info.format || aspectOf(info.width, info.height)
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
        var peak = isTrans && !still ? detectPeak(ffmpeg, file, info) : Promise.resolve(null)
        return peak.then(function (t) {
          if (isTrans) meta.peak = t !== null ? t : meta.duration / 2
          loadMetaIndex()[key] = meta
          metaDirty = true
          lib.meta[file] = meta
          return meta
        })
      })
    })
  }

  // ---------- Pico da transição ----------
  // O pico é o momento do corte: onde o som (whoosh, impacto) é mais forte; sem som,
  // onde a imagem muda mais de um quadro para o outro. Sem ffmpeg ou sem sinal: o meio.
  function parsePeak(text, key) {
    var re = new RegExp('pts_time:([\\d.]+)|' + key.replace(/\./g, '\\.') + '=(-?[\\d.]+|-?inf|nan)', 'g')
    var m
    var t = null
    var values = []
    while ((m = re.exec(text))) {
      if (m[1] !== undefined) t = Number(m[1])
      else if (t !== null) {
        var v = Number(m[2])
        if (isFinite(v)) values.push({ t: t, v: v })
        t = null
      }
    }
    if (values.length < 3) return null
    // Soma de 3 janelas seguidas: um estalo isolado não vira pico.
    var best = null
    for (var i = 1; i < values.length - 1; i++) {
      var sum = values[i - 1].v + values[i].v + values[i + 1].v
      if (!best || sum > best.sum) best = { sum: sum, t: values[i].t }
    }
    return best ? best.t : null
  }

  function sidecarPeak(file) {
    try {
      var info = JSON.parse(fs.readFileSync(file.replace(/\.[^.\\/]+$/, '') + SIDECAR, 'utf8'))
      if (info && info.peak !== undefined && isFinite(Number(info.peak))) return Number(info.peak)
    } catch (error) {}
    return null
  }

  function detectPeak(ffmpeg, file, info) {
    var manual = sidecarPeak(file)
    if (manual !== null) return Promise.resolve(manual)
    var audio = function () {
      if (!info.audio) return Promise.resolve(null)
      var key = 'lavfi.astats.Overall.RMS_level'
      return run(ffmpeg, ['-hide_banner', '-i', file, '-vn', '-af', 'aresample=8000,asetnsamples=n=400:p=0,astats=metadata=1:reset=1,ametadata=print:key=' + key, '-f', 'null', '-'])
        .then(function (r) { return parsePeak(r.stderr, key) })
    }
    var video = function () {
      var key = 'lavfi.scene_score'
      return run(ffmpeg, ['-hide_banner', '-i', file, '-an', '-vf', "scale=160:-2,select='gte(scene,0)',metadata=print:key=" + key, '-f', 'null', '-'])
        .then(function (r) { return parsePeak(r.stderr, key) })
    }
    return audio().then(function (t) { return t !== null ? t : video() }).then(function (t) {
      if (t === null || !(info.duration > 0)) return t
      return Math.max(0, Math.min(info.duration, t))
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
    var cards = $('asset-grid').querySelectorAll('.asset-card')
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
    if (isTrans) {
      var item = lib.itemsByFile && lib.itemsByFile[file]
      var sub = card.querySelector('.asset-sub')
      if (item && sub) {
        var info = transitionInfo(item)
        if (info && sub.textContent.indexOf(info) !== 0) sub.textContent = info + (sub.dataset.where ? ' · ' + sub.dataset.where : '')
      }
      // Formato errado para a sequência aberta (descoberto agora): some da lista.
      var want = activeAspect()
      if (item && want && !sameAspect(itemAspect(item, [item.category, item.group, item.name].join(' ')), want)) card.hidden = true
    }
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
    // Transições: o modelo começa "pico" segundos antes da agulha e fica acima de
    // tudo o que existe no trecho (as camadas de ajuste afetam os dois lados do corte).
    var args = [item.file, meta.sequenceId, meta.videoTracks, meta.audioTracks, meta.duration, '']
    if (isTrans) args.push(meta.peak || 0, true)
    host.evalHost('srtx_prepareTemplate', args).then(function (result) {
      job = result
      return pasteJob(job, meta.duration)
    }).then(function (result) {
      var where = (meta.videoTracks ? 'V' + (job.videoBase + 1) : '') + (meta.videoTracks && meta.audioTracks ? ' e ' : '') + (meta.audioTracks ? 'A' + (job.audioBase + 1) : '')
      var count = result.pasted + (result.pasted === 1 ? ' clipe' : ' clipes')
      if (!isTrans) return notify('“' + item.name + '” colado na agulha (' + count + ', a partir da ' + where + ').', 'ok')
      // Devolve a agulha para o pico (o ⌘V foi feito no começo do modelo).
      return host.evalHost('srtx_setPlayhead', [job.playhead]).catch(function () {}).then(function () {
        notify('“' + item.name + '” com o pico na agulha (' + count + ', a partir da ' + where + ').' + (job.clamped ? ' A agulha estava perto do começo: a transição começa no 0.' : ''), job.clamped ? 'error' : 'ok')
      })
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
    if (isTrans) return insertTransitionFile(item, mode)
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

  // Arquivo de transição: acima de tudo no trecho, cobrindo o quadro, com o pico na agulha.
  function insertTransitionFile(item, mode) {
    var ready = lib.meta[item.file] && lib.meta[item.file].peak !== undefined ? Promise.resolve(lib.meta[item.file]) : buildMeta(item.file)
    ready.then(function (meta) {
      meta = meta || {}
      var peak = meta.peak !== undefined ? meta.peak : (meta.duration || 0) / 2
      return host.evalHost('srtx_insertOverlay', [item.file, mode, meta.duration || 0, !!meta.audio, meta.srcWidth || 0, meta.srcHeight || 0, peak])
    }).then(function (r) {
      var blend = mode === 'tela' ? ', modo Tela' : mode === 'adicao' ? ', modo Adição' : ''
      var extra = r.clamped ? ' A agulha estava perto do começo: a transição começa no 0.' : ''
      notify('“' + item.name + '” na V' + r.track + ' com o pico na agulha' + blend + '.' + extra, r.clamped ? 'error' : 'ok')
    }).catch(function (error) {
      notify(error.message, 'error')
    })
  }

  // "16:9 · pico 0,4s" (o que diferencia uma transição da outra na hora de escolher).
  function transitionInfo(item) {
    var meta = lib.meta[item.file] || (item.template ? cachedMeta(item.file) : null)
    var parts = []
    var aspect = itemAspect(item, [item.category, item.group, item.name].join(' '))
    if (aspect && aspect !== 'other') parts.push(aspectLabel(aspect))
    if (meta && meta.peak !== undefined && meta.duration > 0) parts.push('pico ' + String(Math.round(meta.peak * 10) / 10).replace('.', ',') + 's')
    return parts.join(' · ')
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
    var result = cepFs.showOpenDialogEx(true, false, isTrans ? 'Escolha as transições (.mov, .mp4…) para guardar' : 'Escolha as animações para guardar na biblioteca', '', ['mov', 'mp4', 'm4v', 'mxf', 'webm', 'png', 'jpg', 'jpeg', 'gif'])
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
    host.evalHost('srtx_saveSelection', [prproj, base, isTrans ? THUMB_FRAMES : 1]).then(function (info) {
      // O Premiere grava o quadro como "<nome>.png" (às vezes "<nome>.png.png").
      if (!exists(base + '.png') && exists(base + '.png.png')) {
        try { fs.renameSync(base + '.png.png', base + '.png') } catch (error) {}
      }
      var frames = isTrans ? stitchFrames(base, THUMB_FRAMES) : 1
      var sidecar = {
        sequenceId: info.sequenceId,
        duration: info.duration,
        videoTracks: info.videoTracks,
        audioTracks: info.audioTracks,
        clips: info.clips,
        savedAt: new Date().toISOString()
      }
      if (isTrans) {
        // Agulha dentro da seleção na hora de salvar = pico; senão, o meio.
        sidecar.peak = info.peak !== null && info.peak !== undefined ? info.peak : info.duration / 2
        sidecar.format = aspectOf(info.width, info.height)
        sidecar.width = info.width
        sidecar.height = info.height
        sidecar.frames = frames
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

  // Junta os quadros <base>.f1.png … .fN.png numa tira (<base>.png) para a miniatura
  // animada. Sem ffmpeg, fica só o quadro do meio. Devolve quantos quadros a tira tem.
  var THUMB_FRAMES = 8

  function frameFile(base, i) {
    var file = base + '.f' + i + '.png'
    if (!exists(file) && exists(file + '.png')) {
      try { fs.renameSync(file + '.png', file) } catch (error) {}
    }
    return exists(file) ? file : null
  }

  function stitchFrames(base, count) {
    var files = []
    for (var i = 1; i <= count; i++) {
      var f = frameFile(base, i)
      if (f) files.push(f)
    }
    var cleanup = function () { files.forEach(function (f) { try { fs.unlinkSync(f) } catch (error) {} }) }
    if (!files.length) return 1
    var ffmpeg = findTools().ffmpeg
    var made = false
    if (ffmpeg && files.length > 1) {
      var args = ['-hide_banner', '-v', 'error', '-y']
      files.forEach(function (f) { args.push('-i', f) })
      var inputs = files.map(function (f, n) { return '[' + n + ']scale=' + THUMB * 2 + ':-2[s' + n + ']' }).join(';')
      var chain = files.map(function (f, n) { return '[s' + n + ']' }).join('') + 'hstack=inputs=' + files.length
      args.push('-filter_complex', inputs + ';' + chain, '-frames:v', '1', base + '.png')
      try {
        childProcess.execFileSync(ffmpeg, args, { windowsHide: true, timeout: 60000 })
        made = exists(base + '.png')
      } catch (error) {}
    }
    if (!made) {
      try { fs.copyFileSync(files[Math.floor((files.length - 1) / 2)], base + '.png') } catch (error) {}
      cleanup()
      return 1
    }
    cleanup()
    return files.length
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

  // ---------- Transições: importar do projeto aberto ----------
  // Lê as sequências do projeto do Premiere, fica só com 16:9 e 9:16 (qualquer
  // resolução: HD, 4K, 720…), dá a cada uma um nome reconhecível e guarda como modelo.
  var FORMAT_DIRS = { '16x9': '16x9 Horizontal', '9x16': '9x16 Vertical' }
  var GENERIC_PART = /^(sequ[eêé]nc[eia]s?|seqs?|transi[cçt]\w*|presets?|projects?|projetos?|templates?|modelos?|assets?|elements?|elementos?|bins?|pastas?|folder|\d{3,4}\s*[px]?|\d+\s*[x:×]\s*\d+|hd|fhd|uhd|full\s*hd|[248]k|horizontal|vertical|stories|reels?|shorts|wide(screen)?|landscape|portrait|1080p?|2160p?|720p?)$/i
  var FORMAT_WORDS = /[\s_\-–—()[\]]*\b(\d+\s*[x:×]\s*\d+|hd|fhd|uhd|full\s*hd|[248]k|1080p?|2160p?|720p?|horizontal|vertical|stories|reels?|landscape|portrait|wide(screen)?)\b[\s_\-–—()[\]]*/gi
  var GENERIC_NAME = /^(sequ[eêé]nc[eia]|seq|untitled|sem t[ií]tulo|sin t[ií]tulo|transi[cçt]\w*|nested sequence|sequ[eê]ncia aninhada)?[\s_\-#.]*\d*$/i

  function tidy(text) {
    return String(text).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–—·.,]+|[\s\-–—·.,]+$/g, '').trim()
  }

  // "Pack/Zoom/16x9" + "Zoom In 03 16x9 HD" → "Zoom In 03"; nome genérico ("Sequence 03")
  // ganha o contexto da pasta: "Glitch · 03".
  function recognizableName(seq, projectName) {
    var name = tidy(String(seq.name).replace(FORMAT_WORDS, ' '))
    var context = String(seq.bin || '').split('/').map(function (part) { return tidy(part.replace(FORMAT_WORDS, ' ')) }).filter(function (part) {
      return part && !GENERIC_PART.test(part) && part.toLowerCase() !== String(projectName || '').toLowerCase()
    })
    var lower = name.toLowerCase()
    var generic = !name || GENERIC_NAME.test(name)
    var parts = []
    if (generic) parts = context.slice(-2)
    else if (context.length && lower.indexOf(context[context.length - 1].toLowerCase()) === -1) parts = context.slice(-1)
    var number = generic ? (/(\d+)\s*$/.exec(name) || [])[1] : null
    var base = generic ? parts.concat(number ? [number] : []).join(' · ') : parts.concat([name]).join(' · ')
    return safeFileName(base || name || 'Transição')
  }

  function variantTag(seq) {
    var big = Math.max(seq.width, seq.height)
    return big >= 3800 ? '4K' : big >= 2500 ? '2.7K' : big >= 1900 ? 'HD' : big >= 1260 ? '720' : big + 'p'
  }

  // Sequências do projeto que já viraram modelo (para não importar duas vezes).
  function importedSources() {
    var seen = {}
    var walk = function (dir, depth) {
      if (depth > 4) return
      listDir(dir).forEach(function (e) {
        var full = path.join(dir, e.name)
        if (e.isDirectory()) return walk(full, depth + 1)
        if (e.name.slice(-SIDECAR.length) !== SIDECAR) return
        try {
          var info = JSON.parse(fs.readFileSync(full, 'utf8'))
          if (info.source && info.source.sequenceId) seen[info.source.project + '|' + info.source.sequenceId] = true
        } catch (error) {}
      })
    }
    lib.roots.forEach(function (r) { walk(r, 0) })
    return seen
  }

  function startImport() {
    if (!host.available) return notify('Abra o painel dentro do Premiere para importar as transições do projeto.', 'error')
    notify('Lendo as sequências do projeto aberto…', 'ok')
    host.evalHost('srtx_listProjectSequences').then(function (result) {
      var seen = importedSources()
      var already = 0
      var found = []
      result.sequences.forEach(function (seq) {
        var format = aspectOf(seq.width, seq.height)
        if (format !== '16x9' && format !== '9x16') return
        if (!seq.clips || /^SRTX\b/i.test(seq.bin)) return
        if (seen[result.path + '|' + seq.id]) { already++; return }
        seq.format = format
        found.push(seq)
      })
      // Nomes: reconhecíveis e sem repetir dentro do mesmo formato. Repetidos ganham a
      // resolução (HD, 4K…) e, se ainda empatar, um número.
      var groupBy = function (key) {
        var groups = {}
        found.forEach(function (seq) { (groups[key(seq)] = groups[key(seq)] || []).push(seq) })
        return groups
      }
      found.forEach(function (seq) { seq.label = recognizableName(seq, result.project) })
      var byName = groupBy(function (seq) { return seq.format + '|' + seq.label.toLowerCase() })
      Object.keys(byName).forEach(function (k) {
        if (byName[k].length > 1) byName[k].forEach(function (seq) { seq.label += ' ' + variantTag(seq) })
      })
      byName = groupBy(function (seq) { return seq.format + '|' + seq.label.toLowerCase() })
      Object.keys(byName).forEach(function (k) {
        if (byName[k].length > 1) byName[k].forEach(function (seq, n) { seq.label += ' ' + (n + 1) })
      })
      // Transição costuma ter poucos segundos; sequências longas (a edição) vêm desmarcadas.
      found.forEach(function (seq) { seq.checked = seq.duration > 0 && seq.duration <= 12 })
      found.sort(function (a, b) { return a.format === b.format ? a.label.localeCompare(b.label, undefined, { numeric: true }) : a.format === '16x9' ? -1 : 1 })
      if (!found.length) {
        return notify(already ? 'As transições 16:9 e 9:16 deste projeto já estão na aba (' + already + ').' : 'Nenhuma sequência 16:9 ou 9:16 neste projeto.', already ? 'ok' : 'error')
      }
      lib.importing = { found: found, project: result.project || 'Projeto', path: result.path, activeId: result.activeId, already: already }
      lib.adding = null
      lib.managing = false
      notify(null)
      renderPanels()
    }).catch(function (error) {
      notify(error.message, 'error')
    })
  }

  function renderImport() {
    var box = $('asset-importing')
    if (!box) return
    box.hidden = !lib.importing
    if (!lib.importing) return
    var imp = lib.importing
    var count = function (f) { return imp.found.filter(function (s) { return s.format === f }).length }
    $('asset-import-title').textContent = imp.found.length + ' no projeto “' + imp.project + '”: ' +
      count('16x9') + ' em 16:9 e ' + count('9x16') + ' em 9:16' + (imp.already ? ' (' + imp.already + ' já importadas)' : '') + '.'
    var list = $('asset-import-list')
    list.innerHTML = ''
    imp.found.forEach(function (seq) {
      var li = document.createElement('li')
      var label = document.createElement('label')
      var check = document.createElement('input')
      check.type = 'checkbox'
      check.checked = seq.checked
      check.addEventListener('change', function () { seq.checked = this.checked; updateImportButton() })
      var name = document.createElement('span')
      name.className = 'import-name'
      name.textContent = seq.label
      name.title = (seq.bin ? seq.bin + '/' : '') + seq.name
      var tag = document.createElement('span')
      tag.className = 'import-tag'
      tag.textContent = aspectLabel(seq.format) + ' · ' + seq.width + '×' + seq.height + ' · ' + formatDuration(seq.duration)
      label.appendChild(check)
      label.appendChild(name)
      label.appendChild(tag)
      li.appendChild(label)
      list.appendChild(li)
    })
    if (!$('asset-import-cat').value) $('asset-import-cat').value = imp.project
    updateImportButton()
  }

  function updateImportButton() {
    var n = lib.importing ? lib.importing.found.filter(function (s) { return s.checked }).length : 0
    $('asset-import-go').textContent = n ? 'Importar ' + n : 'Importar'
    $('asset-import-go').disabled = !n
  }

  function runImport() {
    var imp = lib.importing
    if (!imp || imp.running) return
    var picked = imp.found.filter(function (s) { return s.checked })
    if (!picked.length) return
    var category = safeFileName($('asset-import-cat').value) || safeFileName(imp.project) || 'Projeto'
    var clean = $('asset-import-clean').checked
    var root = lib.roots[0] || transitionsHome()
    if (lib.roots.indexOf(root) === -1) {
      lib.roots.unshift(root)
      saveRoots()
    }
    var existing = findCategory(category)
    var catDir = existing && existing.root === root ? existing.dir : null
    if (!catDir) {
      try { fs.mkdirSync(root, { recursive: true }) } catch (error) {}
      catDir = nextCategoryDir(root, category)
    }
    imp.running = true
    $('asset-import-go').disabled = true
    var done = 0
    var failed = []
    var step = function (i) {
      if (i >= picked.length) return Promise.resolve()
      var seq = picked[i]
      notify('Importando ' + (i + 1) + ' de ' + picked.length + ': “' + seq.label + '”…', 'ok')
      var dir = path.join(catDir, FORMAT_DIRS[seq.format])
      try { fs.mkdirSync(dir, { recursive: true }) } catch (error) {}
      var prproj = freeName(dir, seq.label + '.prproj')
      var base = prproj.replace(/\.prproj$/i, '')
      return host.evalHost('srtx_exportTransition', [seq.id, prproj, base, THUMB_FRAMES, !clean]).then(function (info) {
        var frames = stitchFrames(base, THUMB_FRAMES)
        fs.writeFileSync(base + SIDECAR, JSON.stringify({
          sequenceId: info.sequenceId,
          duration: info.duration,
          videoTracks: info.videoTracks,
          audioTracks: info.audioTracks,
          clips: info.clips,
          peak: info.peak,
          format: seq.format,
          width: seq.width,
          height: seq.height,
          frames: frames,
          source: { project: imp.path, sequenceId: seq.id, name: seq.name, bin: seq.bin },
          savedAt: new Date().toISOString()
        }, null, 2))
        done++
      }).catch(function (error) {
        failed.push(seq.label + ' (' + error.message + ')')
        try { fs.unlinkSync(prproj) } catch (ignored) {}
      }).then(function () { return step(i + 1) })
    }
    step(0).then(function () {
      return imp.activeId ? host.evalHost('srtx_openSequenceById', [imp.activeId]).catch(function () {}) : null
    }).then(function () {
      lib.importing = null
      scan()
      render()
      if (failed.length) notify('Importei ' + done + '. Falharam: ' + failed.join('; '), 'error')
      else notify(done + (done === 1 ? ' transição importada' : ' transições importadas') + ' em “' + category + '” (16:9 e 9:16 separadas).', 'ok')
    })
  }

  // ---------- Formato e modo de visualização ----------
  function refreshSeqAspect() {
    if (!isTrans || !host.available) return Promise.resolve()
    return host.evalHost('srtx_activeFrame').then(function (r) {
      var next = aspectOf(r.width, r.height)
      next = next === '16x9' || next === '9x16' ? next : null
      if (next !== lib.seqAspect) {
        lib.seqAspect = next
        renderAspect()
        renderGrid()
      }
    }).catch(function () {})
  }

  function renderAspect() {
    var box = $('asset-aspect')
    if (!box) return
    box.innerHTML = ''
    var options = [['auto', lib.seqAspect ? 'Da sequência (' + aspectLabel(lib.seqAspect) + ')' : 'Da sequência'], ['16x9', '16:9'], ['9x16', '9:16'], ['all', 'Todos']]
    options.forEach(function (o) {
      var b = document.createElement('button')
      b.type = 'button'
      b.className = 'chip-filter small' + (lib.aspect === o[0] ? ' is-on' : '')
      b.textContent = o[1]
      b.title = o[0] === 'auto' ? 'Mostra só as transições do formato da sequência aberta' : o[0] === 'all' ? 'Mostra todos os formatos' : 'Só ' + o[1]
      b.addEventListener('click', function () {
        lib.aspect = o[0]
        try { localStorage.setItem(ASPECT_KEY, o[0]) } catch (error) {}
        renderAspect()
        renderGrid()
      })
      box.appendChild(b)
    })
  }

  function renderViewToggle() {
    var button = $('asset-view')
    if (!button) return
    var list = lib.view === 'list'
    button.classList.toggle('is-on', list)
    button.title = list ? 'Ver em grade (miniaturas grandes)' : 'Ver em lista (miniatura menor, nome em destaque)'
    button.innerHTML = list
      ? '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="9" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="2.5" y="9" width="4.5" height="4.5" rx="1" /><rect x="9" y="9" width="4.5" height="4.5" rx="1" /></svg>'
      : '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="3" width="3.5" height="3" rx=".8" /><path d="M8 4.5h5.5" /><rect x="2.5" y="10" width="3.5" height="3" rx=".8" /><path d="M8 11.5h5.5" /></svg>'
  }

  function toggleView() {
    lib.view = lib.view === 'list' ? 'grid' : 'list'
    try { localStorage.setItem(VIEW_KEY, lib.view) } catch (error) {}
    renderViewToggle()
    renderGrid()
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
        b.title = isTrans
          ? 'Pico na agulha, acima de tudo, cobrindo o quadro' + (m[0] === 'normal' ? '' : ', com modo ' + (m[0] === 'tela' ? 'Tela' : 'Adição'))
          : m[0] === 'normal' ? 'Na agulha, com a duração do arquivo' : 'Do tamanho da seleção (ou In/Out), acima de tudo, cobrindo o quadro, com modo ' + (m[0] === 'tela' ? 'Tela' : 'Adição')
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
    var roots = scanRoots().filter(function (r) { return lib.categories.some(function (c) { return c.root === r }) })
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
    grid.classList.toggle('is-list', lib.view === 'list')
    var empty = $('asset-empty')
    var items = currentItems()
    if (!lib.categories.length) {
      empty.hidden = false
      empty.textContent = isTrans
        ? 'Nenhuma transição ainda. Abra o projeto com as transições e clique em “Do projeto aberto”, ou salve uma seleção da timeline.'
        : lib.roots.length
        ? 'Nenhuma animação encontrada nas pastas escolhidas.'
        : 'Escolha a pasta das suas animações em “Pastas…”.'
      return
    }
    empty.hidden = items.length > 0
    empty.textContent = lib.query ? 'Nada encontrado para “' + lib.query + '”.'
      : isTrans && activeAspect() ? 'Nenhuma transição ' + aspectLabel(activeAspect()) + ' aqui. Troque o formato acima.' : 'Nada aqui ainda.'
    var showCategory = !!lib.query || lib.category === ALL || lib.category === FAVORITES
    var fragment = document.createDocumentFragment()
    lib.itemsByFile = {}
    items.forEach(function (item) { lib.itemsByFile[item.file] = item })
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
      if (isTrans) {
        var info = transitionInfo(item)
        var where = showCategory ? item.category + (item.group ? ' · ' + item.group : '') : item.group
        sub.textContent = [info, where].filter(Boolean).join(' · ')
        sub.dataset.where = where || ''
        card.title = item.name + '\n' + (info ? info + '\n' : '') + 'Clique duplo ou + para pôr o pico na agulha'
      }

      card.appendChild(thumb)
      card.appendChild(name)
      if (sub.textContent || isTrans) card.appendChild(sub)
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

    renderImport()
    var addBox = $('asset-adding')
    addBox.hidden = !lib.adding
    if (!lib.adding) return
    var selection = lib.adding.mode === 'selection'
    var count = lib.adding.files.length
    $('asset-adding-title').textContent = selection
      ? 'Os clipes selecionados na timeline viram um modelo, com efeitos, camadas de ajuste e áudio.'
      : count === 1 ? path.basename(lib.adding.files[0]) : count + ' arquivos'
    $('asset-sel-name-row').hidden = !selection
    $('asset-adding-hint').textContent = selection && isTrans
      ? 'Antes de salvar, deixe a agulha no pico (no corte): ao aplicar, esse ponto cai exatamente na agulha. Sem isso, o pico é o meio.'
      : selection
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
    renderAspect()
    renderViewToggle()
    renderGrid()
    renderPanels()
  }

  function refreshTracks() {
    var select = $('asset-track')
    if (!select) return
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
    if (isTrans) {
      var demoTrans = { 'Zoom · 16x9 Horizontal': ['Zoom In Rápido', 'Zoom Out Blur'], 'Zoom · 9x16 Vertical': ['Zoom In Rápido (9x16)'], Glitch: ['Glitch RGB · 03', 'Light Leak Laranja'] }
      lib.categories = Object.keys(demoTrans).map(function (name) {
        return { name: name, order: name, dir: '', mediaDir: '', root: '', groups: [], items: demoTrans[name].map(function (n) { return { name: n, file: '/demo/' + name + '/' + n + '.mov', group: '' } }) }
      })
      return
    }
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
        if (!isTrans) addOverlayRoot()
        scan()
      } else {
        demo()
      }
      try { lib.aspect = localStorage.getItem(ASPECT_KEY) || 'auto' } catch (error) {}
    } else if (isTrans && host.available) {
      // As pastas da Biblioteca podem ter mudado (categorias de transição novas).
      scan()
    }
    refreshTracks()
    render()
    refreshSeqAspect()
  }

  // Pastas desta aba (a aba Transições lê as da Biblioteca para achar as transições).
  function rootsList() {
    if (!lib.loaded && host.available) {
      lib.roots = loadRoots()
      if (!isTrans) addOverlayRoot()
    }
    return lib.roots.slice()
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
    if ($('asset-track')) {
      $('asset-track').addEventListener('change', function () {
        try { localStorage.setItem(TRACK_KEY, this.value) } catch (error) {}
      })
    }
    $('asset-folders').addEventListener('click', function () {
      lib.managing = !lib.managing
      lib.adding = null
      lib.importing = null
      renderPanels()
    })
    if ($('asset-view')) $('asset-view').addEventListener('click', toggleView)
    if ($('asset-import')) {
      $('asset-import').addEventListener('click', startImport)
      $('asset-import-go').addEventListener('click', runImport)
      $('asset-import-cancel').addEventListener('click', function () {
        if (lib.importing && lib.importing.running) return
        lib.importing = null
        renderPanels()
      })
      $('asset-import-all').addEventListener('click', function () {
        if (!lib.importing) return
        var all = lib.importing.found.every(function (s) { return s.checked })
        lib.importing.found.forEach(function (s) { s.checked = !all })
        renderImport()
      })
    }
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
  return { show: show, hide: hide, rescan: function () { scan(); render() }, roots: rootsList, premiereKeys: premiereKeys, pasteJob: pasteJob, ffmpegPath: function () { return findTools().ffmpeg } }
  }

  window.SRTXAssets = createLibrary({ prefix: 'asset', key: 'srtx.assets' })
  window.SRTXTransitions = createLibrary({
    prefix: 'trans',
    key: 'srtx.trans',
    transitions: true,
    sharedRoots: function () { return window.SRTXAssets.roots() }
  })
})()
