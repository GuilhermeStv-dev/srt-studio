/* Aba Camadas: camada de ajuste (vazia ou com Transformar), marca d'água e outras
 * camadas salvas pelo usuário, sempre do tamanho da seleção (ou do In/Out) e acima
 * de tudo o que existe naquele trecho. Mais atalhos: print do quadro e fechar as
 * outras sequências. As camadas salvas usam o mesmo caminho dos modelos da
 * Biblioteca (D-029): .prproj + .srtx.json, colados com ⌘C/⌘V e esticados. */
(function () {
  'use strict'

  var host = window.SRTXHost
  var fs = host.nodeRequire('fs')
  var path = host.nodeRequire('path')
  var os = host.nodeRequire('os')

  var ADJUSTMENT = { file: 'adjustment-layer.prproj', sequenceId: '889faaa8-49fd-4fa7-a6ff-b3500c5f01b7' }
  var WATERMARK = "Marca d'água"
  var SIDECAR = '.srtx.json'

  var state = { layers: [], busy: false, saving: false, loaded: false }

  var $ = function (id) { return document.getElementById(id) }

  function notify(message, kind) {
    if (window.SRTXApp) window.SRTXApp.notice(message, kind)
  }

  function userDataDir() {
    if (process.env.APPDATA) return process.env.APPDATA
    if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support')
    return path.join(os.homedir(), '.config')
  }

  function layersDir() {
    var dir = path.join(userDataDir(), 'SRTX', 'layers')
    try { fs.mkdirSync(dir, { recursive: true }) } catch (error) {}
    return dir
  }

  function adjustmentTemplate() {
    return path.join(host.extensionPath(), 'assets', ADJUSTMENT.file)
  }

  function scan() {
    state.layers = []
    if (!fs) return
    var dir = layersDir()
    var names = []
    try { names = fs.readdirSync(dir) } catch (error) {}
    names.filter(function (n) { return /\.prproj$/i.test(n) }).forEach(function (n) {
      var base = path.join(dir, n.replace(/\.prproj$/i, ''))
      var info = null
      try { info = JSON.parse(fs.readFileSync(base + SIDECAR, 'utf8')) } catch (error) {}
      if (info && info.sequenceId) state.layers.push({ name: n.replace(/\.prproj$/i, ''), file: base + '.prproj', info: info })
    })
    // Marca d'água sempre primeiro.
    state.layers.sort(function (a, b) {
      if (a.name === WATERMARK) return -1
      if (b.name === WATERMARK) return 1
      return a.name.localeCompare(b.name, undefined, { numeric: true })
    })
  }

  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms) }) }

  function run(label, task) {
    if (!host.available) return notify('Demonstração: no Premiere, isto age na timeline.', 'ok')
    if (state.busy) return
    state.busy = true
    render()
    task().catch(function (error) {
      notify(error.message, 'error')
    }).then(function () {
      state.busy = false
      render()
    })
  }

  function addAdjustment(effect) {
    run('ajuste', function () {
      return host.evalHost('srtx_addAdjustment', [adjustmentTemplate(), ADJUSTMENT.sequenceId, effect]).then(function (r) {
        if (r.warning) return notify(r.warning, 'error')
        notify((effect ? 'Camada de ajuste com ' + (r.effect || 'Transformar') : 'Camada de ajuste') + ' na V' + r.track + ', do tamanho da seleção.', 'ok')
      })
    })
  }

  function applyLayer(layer) {
    if (layer.info.fast) {
      return run('camada', function () {
        var fast = layer.info.fast
        return host.evalHost('srtx_addFileLayer', [fast.media, JSON.stringify(fast.components)]).then(function (r) {
          notify('“' + layer.name + '” aplicada na V' + r.track + ', do tamanho da seleção.', 'ok')
        })
      })
    }
    var pasteJob = window.SRTXAssets && window.SRTXAssets.pasteJob
    if (!pasteJob) return notify('A Biblioteca não carregou; reabra o painel.', 'error')
    run('camada', function () {
      var info = layer.info
      var job = null
      return host.evalHost('srtx_prepareLayer', [layer.file, info.sequenceId, info.videoTracks || 0, info.audioTracks || 0]).then(function (r) {
        job = r
        return pasteJob(job, info.duration)
      }).then(function () {
        return host.evalHost('srtx_stretchPasted', [job.target, job.at, job.videoBase, job.stretchTo])
      }).then(function () {
        notify('“' + layer.name + '” aplicada na V' + (job.videoBase + 1) + ', do tamanho da seleção.', 'ok')
      })
    })
  }

  function safeName(name) {
    return String(name).replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60)
  }

  function saveLayer(name) {
    name = safeName(name)
    if (!name) return notify('Dê um nome para a camada.', 'error')
    var base = path.join(layersDir(), name)
    var replacing = fs.existsSync(base + '.prproj')
    run('salvar', function () {
      // Regrava por cima só a camada com o mesmo nome (ex.: trocar a marca d'água).
      var tmp = base + '.novo'
      var fast = null
      return host.evalHost('srtx_captureClip').then(function (r) {
        fast = r.fast
        return host.evalHost('srtx_saveSelection', [tmp + '.prproj', tmp])
      }).then(function (info) {
        ;['.prproj', '.png', SIDECAR].forEach(function (ext) { try { fs.unlinkSync(base + ext) } catch (error) {} })
        fs.renameSync(tmp + '.prproj', base + '.prproj')
        if (fs.existsSync(tmp + '.png')) fs.renameSync(tmp + '.png', base + '.png')
        else if (fs.existsSync(tmp + '.png.png')) fs.renameSync(tmp + '.png.png', base + '.png')
        fs.writeFileSync(base + SIDECAR, JSON.stringify({
          sequenceId: info.sequenceId,
          duration: info.duration,
          videoTracks: info.videoTracks,
          audioTracks: info.audioTracks,
          clips: info.clips,
          fast: fast,
          savedAt: new Date().toISOString()
        }, null, 2))
        state.saving = false
        scan()
        notify((replacing ? 'Camada “' + name + '” trocada.' : 'Camada “' + name + '” salva.') + ' Agora é só selecionar um trecho e clicar nela.', 'ok')
      })
    })
  }

  function removeLayer(layer) {
    if (!window.confirm('Tirar “' + layer.name + '” das camadas? (O arquivo do modelo é apagado; nada no seu projeto muda.)')) return
    var base = layer.file.replace(/\.prproj$/i, '')
    ;['.prproj', '.png', SIDECAR].forEach(function (ext) { try { fs.unlinkSync(base + ext) } catch (error) {} })
    scan()
    render()
  }

  function screenshot() {
    run('print', function () {
      return host.evalHost('srtx_screenshot').then(function (r) {
        notify('Print salvo em “SRTX Prints” (pasta do projeto) e importado no projeto.', 'ok')
        return r
      })
    })
  }

  // ---------- Novo vídeo (D-032) ----------
  // <Vídeos>/2. Premiere Pro/<Cliente>/###  →  <Cliente>/<MM. Mês>/<N>. <nome>/
  // Projeto renomeado para "<Prefixo> - <nome>.prproj" (prefixo tirado dos vídeos já feitos).
  var MONTHS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
  var SKIP_COPY = /^(\.DS_Store|Adobe Premiere Pro Auto-Save|Adobe Premiere Pro Audio Previews|Auto-Save|SRTX Prints)$|\.prproj \(\d{4}-/i
  var CLIENT_KEY = 'srtx.video.client'
  var video = { open: false, busy: false, clients: [] }

  function premiereRoots() {
    var roots = []
    var bases = []
    if (process.env.OneDrive) bases.push(process.env.OneDrive)
    var cloud = path.join(os.homedir(), 'Library', 'CloudStorage')
    try { fs.readdirSync(cloud).forEach(function (n) { if (/^OneDrive/i.test(n)) bases.push(path.join(cloud, n)) }) } catch (error) {}
    bases.forEach(function (base) {
      ;['Videos', 'Vídeos'].forEach(function (v) {
        var dir = path.join(base, v, '2. Premiere Pro')
        if (fs.existsSync(dir) && roots.indexOf(dir) === -1) roots.push(dir)
      })
    })
    return roots
  }

  function listClients() {
    var clients = []
    premiereRoots().forEach(function (root) {
      var names = []
      try { names = fs.readdirSync(root) } catch (error) {}
      names.forEach(function (name) {
        var template = path.join(root, name, '###')
        if (fs.existsSync(template)) clients.push({ name: name, dir: path.join(root, name), template: template })
      })
    })
    return clients
  }

  function monthDir(client) {
    var now = new Date()
    var label = ('0' + (now.getMonth() + 1)).slice(-2) + '. ' + MONTHS[now.getMonth()]
    // Clientes antigos usam <ano>/<mês>; a NuevaBet usa o mês direto.
    var yearDir = path.join(client.dir, String(now.getFullYear()))
    var base = fs.existsSync(yearDir) ? yearDir : client.dir
    return path.join(base, label)
  }

  function nextNumber(dir) {
    var max = 0
    try {
      fs.readdirSync(dir).forEach(function (n) {
        var m = /^(\d+)\s*\./.exec(n)
        if (m) max = Math.max(max, Number(m[1]))
      })
    } catch (error) {}
    return max + 1
  }

  // Prefixo dos projetos já feitos (ex.: "Nuevabet"), senão o nome do cliente.
  function projectPrefix(client) {
    var counts = {}
    var walk = function (dir, depth) {
      var entries = []
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (error) { return }
      entries.forEach(function (e) {
        if (e.isDirectory() && depth < 3 && e.name !== '###') walk(path.join(dir, e.name), depth + 1)
        var m = !e.isDirectory() && /^(.+?) - .+\.prproj$/.exec(e.name)
        if (m) counts[m[1]] = (counts[m[1]] || 0) + 1
      })
    }
    walk(client.dir, 0)
    var best = client.name
    var top = 0
    Object.keys(counts).forEach(function (k) { if (counts[k] > top) { top = counts[k]; best = k } })
    return best
  }

  function cleanVideoName(name) {
    return String(name).replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100)
  }

  function videoPlan() {
    var client = video.clients.filter(function (c) { return c.name === $('video-client').value })[0]
    var name = cleanVideoName($('video-name').value)
    if (!client) return null
    var month = monthDir(client)
    var folder = nextNumber(month) + '. ' + (name || '…')
    var project = projectPrefix(client) + ' - ' + (name || '…') + '.prproj'
    return { client: client, name: name, month: month, folder: path.join(month, folder), project: project }
  }

  function renderVideoPreview() {
    var plan = videoPlan()
    $('video-preview').textContent = plan
      ? 'Pasta: ' + path.basename(plan.month) + ' / ' + path.basename(plan.folder) + '\nProjeto: ' + plan.project
      : 'Nenhum cliente com a pasta ### encontrado em Vídeos/2. Premiere Pro.'
  }

  function openVideoForm() {
    showPane('atalhos')
    video.clients = listClients()
    video.open = true
    var select = $('video-client')
    select.innerHTML = ''
    video.clients.forEach(function (c) {
      var o = document.createElement('option')
      o.value = c.name
      o.textContent = c.name
      select.appendChild(o)
    })
    var saved = localStorage.getItem(CLIENT_KEY) || 'NuevaBet'
    if (video.clients.some(function (c) { return c.name === saved })) select.value = saved
    $('video-name').value = ''
    render()
    renderVideoPreview()
    $('video-name').focus()
  }

  // Copia a ### sem caches, auto-save e backups, trocando "[Nome do Vídeo]" pelo nome do projeto.
  function copyTemplate(from, to, projectBase) {
    var fsp = fs.promises
    var copyDir = function (src, dest) {
      return fsp.mkdir(dest, { recursive: true }).then(function () {
        return fsp.readdir(src, { withFileTypes: true })
      }).then(function (entries) {
        return entries.reduce(function (chain, e) {
          return chain.then(function () {
            if (SKIP_COPY.test(e.name)) return
            // O Mac guarda "í" decomposto (NFD): normaliza antes de trocar o nome.
            var target = path.join(dest, e.name.normalize('NFC').split('[Nome do Vídeo]').join(projectBase))
            if (e.isDirectory()) return copyDir(path.join(src, e.name), target)
            return fsp.copyFile(path.join(src, e.name), target, fs.constants.COPYFILE_EXCL)
          })
        }, Promise.resolve())
      })
    }
    return copyDir(from, to)
  }

  function findProject(folder) {
    var found = null
    var walk = function (dir, depth) {
      var entries = []
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (error) { return }
      entries.forEach(function (e) {
        if (found) return
        if (e.isDirectory() && depth < 2) walk(path.join(dir, e.name), depth + 1)
        else if (/\.prproj$/i.test(e.name)) found = path.join(dir, e.name)
      })
    }
    walk(folder, 0)
    return found
  }

  function createVideo() {
    if (video.busy) return
    var plan = videoPlan()
    if (!plan) return notify('Escolha o cliente.', 'error')
    if (!plan.name) return notify('Dê um nome para o vídeo.', 'error')
    if (fs.existsSync(plan.folder)) return notify('Já existe uma pasta com esse nome.', 'error')
    var projectBase = plan.project.replace(/\.prproj$/i, '')
    video.busy = true
    $('video-ok').disabled = true
    localStorage.setItem(CLIENT_KEY, plan.client.name)
    notify('Copiando a pasta padrão…', 'ok')
    copyTemplate(plan.client.template, plan.folder, projectBase).then(function () {
      var prproj = findProject(plan.folder)
      if (!prproj) throw new Error('Pasta criada, mas não achei o projeto (.prproj) dentro da ###.')
      // Se a ### tinha outro nome de projeto, renomeia para o padrão.
      var wanted = path.join(path.dirname(prproj), plan.project)
      if (prproj !== wanted && !fs.existsSync(wanted)) { fs.renameSync(prproj, wanted); prproj = wanted }
      if (!host.available) return prproj
      return host.evalHost('srtx_openProject', [prproj]).then(function () { return prproj })
    }).then(function (prproj) {
      video.open = false
      notify('“' + path.basename(plan.folder) + '” criado em ' + path.basename(plan.month) + ' e aberto no Premiere.', 'ok')
      return prproj
    }).catch(function (error) {
      notify(error.message, 'error')
    }).then(function () {
      video.busy = false
      $('video-ok').disabled = false
      render()
    })
  }

  function closeOthers() {
    run('fechar', function () {
      return host.evalHost('srtx_closeOtherSequences').then(function (r) {
        notify(r.closed ? 'Fechei ' + r.closed + (r.closed === 1 ? ' sequência.' : ' sequências.') : 'Nenhuma outra sequência aberta.', 'ok')
      })
    })
  }

  // ---------- Render ----------
  function button(cls, title, sub, icon, onClick) {
    var b = document.createElement('button')
    b.type = 'button'
    b.className = 'layer-btn ' + cls
    b.disabled = state.busy
    b.innerHTML = icon
    var text = document.createElement('span')
    text.className = 'layer-text'
    var t = document.createElement('span')
    t.className = 'layer-title'
    t.textContent = title
    text.appendChild(t)
    if (sub) {
      var s = document.createElement('span')
      s.className = 'layer-sub'
      s.textContent = sub
      text.appendChild(s)
    }
    b.appendChild(text)
    b.addEventListener('click', onClick)
    return b
  }

  var ICON_ADJ = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="5" width="14" height="10" rx="2"/><path d="M3 10h14"/></svg>'
  var ICON_TRANSFORM = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="5" y="5" width="10" height="10" rx="1.5"/><path d="M2.5 7.5V2.5h5M17.5 12.5v5h-5"/></svg>'
  var ICON_MARK = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3l2.2 4.5 4.8.7-3.5 3.4.8 4.9L10 14.2 5.7 16.5l.8-4.9L3 8.2l4.8-.7z"/></svg>'
  var ICON_LAYER = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3l7 4-7 4-7-4z"/><path d="M3 11l7 4 7-4"/></svg>'
  var ICON_SHOT = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="6" width="14" height="10" rx="2"/><circle cx="10" cy="11" r="2.6"/><path d="M7.5 6l1-2h3l1 2"/></svg>'
  var ICON_NEW = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h3.2l1.6 1.8h6.2A1.5 1.5 0 0 1 17 8.3v6.2A1.5 1.5 0 0 1 15.5 16h-11A1.5 1.5 0 0 1 3 14.5z"/><path d="M10 9v4.5M7.8 11.2h4.4"/></svg>'
  var ICON_CLOSE = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4" width="14" height="12" rx="2"/><path d="M8 8l4 4M12 8l-4 4"/></svg>'

  function render() {
    var box = $('layer-main')
    if (!box) return
    box.innerHTML = ''
    box.appendChild(button('is-primary', 'Camada de ajuste', 'Vazia', ICON_ADJ, function () { addAdjustment('') }))
    box.appendChild(button('is-primary', 'Ajuste + Transformar', 'Com o efeito já aplicado', ICON_TRANSFORM, function () { addAdjustment('transform') }))

    var custom = $('layer-custom')
    custom.innerHTML = ''
    var hasMark = state.layers.some(function (l) { return l.name === WATERMARK })
    if (!hasMark) {
      custom.appendChild(button('is-setup', WATERMARK, 'Definir: selecione a marca na timeline e clique', ICON_MARK, function () { saveLayer(WATERMARK) }))
    }
    state.layers.forEach(function (layer) {
      var wrap = document.createElement('div')
      wrap.className = 'layer-item'
      var sub = layer.name === WATERMARK ? 'Do tamanho da seleção' : (layer.info.clips || 1) + (layer.info.clips === 1 ? ' clipe' : ' clipes') + ' · esticada na seleção'
      wrap.appendChild(button('', layer.name, sub, layer.name === WATERMARK ? ICON_MARK : ICON_LAYER, function () { applyLayer(layer) }))
      var menu = document.createElement('span')
      menu.className = 'layer-actions'
      var swap = document.createElement('button')
      swap.type = 'button'
      swap.className = 'link'
      swap.textContent = 'Trocar'
      swap.title = 'Selecione na timeline a versão nova e clique'
      swap.disabled = state.busy
      swap.addEventListener('click', function () { saveLayer(layer.name) })
      var remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'link'
      remove.textContent = 'Tirar'
      remove.disabled = state.busy
      remove.addEventListener('click', function () { removeLayer(layer) })
      menu.appendChild(swap)
      menu.appendChild(remove)
      wrap.appendChild(menu)
      custom.appendChild(wrap)
    })

    $('layer-save-form').hidden = !state.saving
    $('layer-save').hidden = state.saving
    $('layer-save').disabled = state.busy

    var tools = $('layer-tools')
    tools.innerHTML = ''
    if (!video.open) tools.appendChild(button('is-tool', 'Novo vídeo', 'Copia a ### do cliente, numera e abre', ICON_NEW, openVideoForm))
    $('video-form').hidden = !video.open
    tools.appendChild(button('is-tool', 'Print do quadro', 'PNG da agulha, importado no projeto', ICON_SHOT, screenshot))
    tools.appendChild(button('is-tool', 'Fechar outras sequências', 'Deixa só a atual aberta', ICON_CLOSE, closeOthers))
  }

  function show() {
    if (!state.loaded) {
      state.loaded = true
      scan()
    }
    render()
  }

  function showPane(name) {
    Array.prototype.forEach.call(document.querySelectorAll('#layer-side .side-item'), function (b) {
      b.classList.toggle('is-on', b.dataset.pane === name)
    })
    Array.prototype.forEach.call(document.querySelectorAll('.layer-pane'), function (pane) {
      pane.hidden = pane.dataset.pane !== name
    })
  }

  function bind() {
    Array.prototype.forEach.call(document.querySelectorAll('#layer-side .side-item'), function (b) {
      b.addEventListener('click', function () { showPane(b.dataset.pane) })
    })
    $('layer-save').addEventListener('click', function () {
      state.saving = true
      render()
      $('layer-save-name').value = ''
      $('layer-save-name').focus()
    })
    $('layer-save-cancel').addEventListener('click', function () {
      state.saving = false
      render()
    })
    $('layer-save-ok').addEventListener('click', function () { saveLayer($('layer-save-name').value) })
    $('video-client').addEventListener('change', renderVideoPreview)
    $('video-name').addEventListener('input', renderVideoPreview)
    $('video-name').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') createVideo()
      if (event.key === 'Escape') { video.open = false; render() }
    })
    $('video-ok').addEventListener('click', createVideo)
    $('video-cancel').addEventListener('click', function () { video.open = false; render() })
    $('layer-save-name').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') saveLayer(this.value)
      if (event.key === 'Escape') { state.saving = false; render() }
    })
  }

  bind()
  window.SRTXLayers = { show: show, hide: function () {} }
})()
