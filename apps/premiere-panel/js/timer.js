/* Aba Tempo: cronômetro por etapa de cada vídeo (D-033).
 * - O vídeo é o projeto aberto no Premiere (detectado sozinho).
 * - Conta só enquanto um programa de edição está na frente (Premiere, After Effects,
 *   Audition, Media Encoder, Photoshop) e você mexeu no mouse/teclado nos últimos
 *   N minutos. Ao ficar parado, o tempo parado é descontado.
 * - Tudo fica num arquivo só no OneDrive (Vídeos/SRTX/tempos.json), que sincroniza
 *   Mac e PC; sem OneDrive, em <dados do usuário>/SRTX/tempos.json. Os vídeos são
 *   identificados pelo nome do projeto (igual nos dois computadores).
 * Sinais do sistema, sem permissão extra: no Mac `lsappinfo` (programa na frente) e
 * `ioreg` (tempo parado); no Windows um PowerShell que fica aberto e lê os dois. */
(function () {
  'use strict'

  var host = window.SRTXHost
  var fs = host.nodeRequire('fs')
  var path = host.nodeRequire('path')
  var os = host.nodeRequire('os')
  var childProcess = host.nodeRequire('child_process')

  var POST = 'Pós-produção' // efeitos visuais, animações, motion
  var DEFAULT_STEPS = ['Decupagem', 'Corte', 'Legenda', 'Sound design', POST, 'Cor', 'Exportação']
  var DEFAULT_OFF = ['Cor'] // etapas que normalmente não faço: já entram puladas em cada vídeo novo
  var EDIT_APPS = /premiere|after effects|audition|media encoder|photoshop/i

  var data = {
    steps: DEFAULT_STEPS.slice(),
    offSteps: DEFAULT_OFF.slice(),
    migrations: {},
    idleMinutes: 3,
    running: false,
    videos: {} // chave = nome do .prproj: {name, path, steps: {etapa: segundos}, done, skipped, current, updated, finished}
  }
  var live = {
    project: null, // {path, name}
    front: '',
    idle: 0,
    reason: 'parado', // contando | fora | ocioso | pausado | sem-projeto
    idleCounted: 0,
    lastTick: Date.now(),
    watcher: null,
    buffer: '',
    dirty: false,
    editing: false
  }

  var $ = function (id) { return document.getElementById(id) }

  function userDataDir() {
    if (process.env.APPDATA) return process.env.APPDATA
    if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support')
    return path.join(os.homedir(), '.config')
  }

  var RUNNING_KEY = 'srtx.timer.running' // ligado/pausado é de cada computador

  // Pasta Vídeos/SRTX dentro do OneDrive (Mac: ~/Library/CloudStorage/OneDrive-*).
  function cloudDir() {
    var bases = []
    if (process.env.OneDrive) bases.push(process.env.OneDrive)
    if (process.env.OneDriveConsumer) bases.push(process.env.OneDriveConsumer)
    var cloud = path.join(os.homedir(), 'Library', 'CloudStorage')
    try { fs.readdirSync(cloud).forEach(function (n) { if (/^OneDrive/i.test(n)) bases.push(path.join(cloud, n)) }) } catch (error) {}
    for (var i = 0; i < bases.length; i++) {
      var names = ['Videos', 'Vídeos']
      for (var j = 0; j < names.length; j++) {
        var videos = path.join(bases[i], names[j])
        if (fs.existsSync(videos)) return path.join(videos, 'SRTX')
      }
    }
    return ''
  }

  var fileCache = ''

  function dataFile() {
    if (fileCache) return fileCache
    var dir = cloudDir() || path.join(userDataDir(), 'SRTX')
    try { fs.mkdirSync(dir, { recursive: true }) } catch (error) {}
    fileCache = path.join(dir, 'tempos.json')
    return fileCache
  }

  function readFile(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (error) { return null }
  }

  // Versões antigas guardavam por caminho do projeto: passa a chave para o nome do .prproj.
  function rekey(videos) {
    var out = {}
    Object.keys(videos || {}).forEach(function (k) {
      var v = videos[k]
      var key = (/\.prproj$/i.test(k) ? path.basename(k) : k).normalize('NFC')
      if (!v.path && k !== key) v.path = k
      if (!v.skipped) v.skipped = {}
      if (!out[key] || (v.updated || 0) > (out[key].updated || 0)) out[key] = v
    })
    return out
  }

  function load() {
    if (!fs) return
    var saved = readFile(dataFile())
    if (!saved) {
      // Primeira vez com o arquivo no OneDrive: traz o que estava só neste computador.
      saved = readFile(path.join(userDataDir(), 'SRTX', 'tempo.json'))
      if (saved) live.dirty = true
    }
    if (saved && saved.steps && saved.steps.length) data.steps = saved.steps
    if (saved && saved.migrations) data.migrations = saved.migrations
    if (saved && Array.isArray(saved.offSteps)) data.offSteps = saved.offSteps
    migrate(!!saved)
    if (saved && saved.idleMinutes) data.idleMinutes = saved.idleMinutes
    if (saved && saved.videos) data.videos = rekey(saved.videos)
    try { data.running = localStorage.getItem(RUNNING_KEY) === '1' } catch (error) {}
  }

  // Arquivos de versões anteriores: entra a etapa Pós-produção (antes da Cor) uma vez só;
  // se depois ela for apagada em "Etapas e pausa…", não volta.
  function migrate(fromFile) {
    if (!data.migrations.postProduction) {
      data.migrations.postProduction = true
      if (data.steps.indexOf(POST) === -1) {
        var at = data.steps.indexOf('Cor')
        if (at === -1) at = data.steps.indexOf('Exportação')
        if (at === -1) at = data.steps.length
        data.steps.splice(at, 0, POST)
      }
      if (fromFile) live.dirty = true
    }
    data.offSteps = data.offSteps.filter(function (s) { return data.steps.indexOf(s) !== -1 })
  }

  // Etapas "normalmente não faço" entram puladas no vídeo, uma vez por vídeo, só se
  // ainda não houver tempo nem conclusão nelas. Vídeo já concluído não muda.
  function applyOffSteps(v) {
    if (v.offApplied || v.finished) return
    v.offApplied = true
    data.offSteps.forEach(function (s) {
      if (!(v.steps[s] >= 1) && !v.done[s]) v.skipped[s] = true
    })
    if (v.skipped[v.current]) {
      var next = data.steps.filter(function (s) { return !v.done[s] && !v.skipped[s] })[0]
      if (next) v.current = next
    }
  }

  // Antes de gravar, junta com o que está no arquivo (o outro computador pode ter
  // gravado): para cada vídeo fica a versão mexida por último.
  function save() {
    if (!fs || !live.dirty) return
    live.dirty = false
    try { localStorage.setItem(RUNNING_KEY, data.running ? '1' : '0') } catch (error) {}
    try {
      var disk = readFile(dataFile())
      if (disk && disk.videos) {
        var other = rekey(disk.videos)
        Object.keys(other).forEach(function (k) {
          var mine = data.videos[k]
          var isCurrent = live.project && live.project.key === k
          if (!mine || (!isCurrent && (other[k].updated || 0) > (mine.updated || 0))) data.videos[k] = other[k]
        })
      }
      // Projeto só aberto, sem tempo nem etapa marcada, não vai para o arquivo.
      var kept = {}
      Object.keys(data.videos).forEach(function (k) {
        var v = data.videos[k]
        var used = Object.keys(v.steps || {}).some(function (st) { return v.steps[st] >= 1 }) ||
          Object.keys(v.done || {}).length ||
          Object.keys(v.skipped || {}).some(function (st) { return data.offSteps.indexOf(st) === -1 })
        if (used) kept[k] = v
      })
      var out = { version: 3, steps: data.steps, offSteps: data.offSteps, migrations: data.migrations, idleMinutes: data.idleMinutes, videos: kept }
      var tmp = dataFile() + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify(out, null, 1))
      fs.renameSync(tmp, dataFile())
    } catch (error) {}
  }

  // ---------- Sinais do sistema ----------
  function startWatcher() {
    if (live.watcher || !childProcess) return
    var command
    var args
    if (process.platform === 'darwin') {
      command = '/bin/sh'
      args = ['-c', 'while :; do f=$(lsappinfo info -only name "$(lsappinfo front)" 2>/dev/null); i=$(ioreg -c IOHIDSystem | awk \'/HIDIdleTime/ {print int($NF/1000000000); exit}\'); echo "$i|$f"; sleep 2; done']
    } else if (process.platform === 'win32') {
      var ps = [
        'Add-Type @"',
        'using System; using System.Runtime.InteropServices;',
        'public class SrtxW { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
        '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);',
        '[StructLayout(LayoutKind.Sequential)] public struct LII { public uint cbSize; public uint dwTime; }',
        '[DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LII l); }',
        '"@',
        'while ($true) { $p = 0; [void][SrtxW]::GetWindowThreadProcessId([SrtxW]::GetForegroundWindow(), [ref]$p);',
        '$n = ""; try { $n = (Get-Process -Id $p).ProductName; if (-not $n) { $n = (Get-Process -Id $p).ProcessName } } catch {}',
        '$l = New-Object SrtxW+LII; $l.cbSize = 8; [void][SrtxW]::GetLastInputInfo([ref]$l);',
        '$i = [int](([Environment]::TickCount - $l.dwTime) / 1000); Write-Output ("$i|" + $n); Start-Sleep -Seconds 2 }'
      ].join('\n')
      command = 'powershell'
      args = ['-NoProfile', '-Command', ps]
    } else {
      return
    }
    try {
      live.watcher = childProcess.spawn(command, args, { windowsHide: true })
    } catch (error) {
      live.watcher = null
      return
    }
    live.watcher.stdout.on('data', function (chunk) {
      live.buffer += String(chunk)
      var lines = live.buffer.split(/\r?\n/)
      live.buffer = lines.pop()
      lines.forEach(function (line) {
        var bar = line.indexOf('|')
        if (bar < 0) return
        live.idle = Number(line.slice(0, bar)) || 0
        live.front = line.slice(bar + 1).replace(/^"LSDisplayName"=/, '').replace(/"/g, '').trim()
      })
    })
    live.watcher.on('exit', function () { live.watcher = null })
  }

  function stopWatcher() {
    if (live.watcher) {
      try { live.watcher.kill() } catch (error) {}
      live.watcher = null
    }
  }

  // ---------- Projeto aberto ----------
  function refreshProject() {
    if (!host.available) {
      live.project = { path: 'demo', key: 'demo', name: 'Vídeo de demonstração' }
      return
    }
    new Promise(function (resolve) {
      window.__adobe_cep__.evalScript('(function(){ try { return app.project && app.project.path ? String(app.project.path) : "" } catch (e) { return "" } })()', resolve)
    }).then(function (projectPath) {
      projectPath = String(projectPath || '')
      if (!projectPath || projectPath === 'EvalScript error.') {
        live.project = null
        return
      }
      var name = path.basename(projectPath).replace(/\.prproj$/i, '')
      if (!live.project || live.project.path !== projectPath) {
        // NFC: o Mac guarda acentos decompostos e o Windows não; a chave tem de bater nos dois.
        live.project = { path: projectPath, key: path.basename(projectPath).normalize('NFC'), name: name.normalize('NFC') }
        renderIfVisible()
      }
    }).catch(function () {})
  }

  function videoFor(project) {
    if (!project) return null
    var v = data.videos[project.key]
    if (!v) v = data.videos[project.key] = { name: project.name, path: project.path, steps: {}, done: {}, skipped: {}, current: data.steps[0], updated: Date.now() }
    if (!v.skipped) v.skipped = {}
    if (!v.done) v.done = {}
    v.path = project.path
    if (data.steps.indexOf(v.current) === -1) v.current = data.steps[0]
    applyOffSteps(v)
    return v
  }

  // ---------- Relógio ----------
  function tick() {
    var now = Date.now()
    var delta = Math.min(5, Math.max(0, (now - live.lastTick) / 1000))
    live.lastTick = now
    var threshold = data.idleMinutes * 60
    var video = videoFor(live.project)
    var reason
    if (!data.running) reason = 'pausado'
    else if (!video) reason = 'sem-projeto'
    else if (host.available && live.watcher && live.front && !EDIT_APPS.test(live.front)) reason = 'fora'
    else if (live.idle >= threshold) reason = 'ocioso'
    else reason = 'contando'

    if (reason === 'contando') {
      video.steps[video.current] = (video.steps[video.current] || 0) + delta
      video.updated = now
      live.dirty = true
      // Tempo contado desde o último toque no mouse/teclado (para descontar se virar ocioso).
      live.idleCounted = live.idle > 2 ? live.idleCounted + delta : 0
    } else if (reason === 'ocioso' && live.reason === 'contando' && video) {
      // Acabou de passar do limite: o tempo parado que foi contado não era trabalho.
      video.steps[video.current] = Math.max(0, (video.steps[video.current] || 0) - live.idleCounted)
      live.idleCounted = 0
      live.dirty = true
    }
    if (reason !== live.reason) {
      live.reason = reason
      renderIfVisible()
    }
    renderClock()
  }

  // ---------- Formatação ----------
  function clock(seconds) {
    seconds = Math.floor(seconds || 0)
    var h = Math.floor(seconds / 3600)
    var m = Math.floor((seconds % 3600) / 60)
    var s = seconds % 60
    return (h ? h + ':' + ('0' + m).slice(-2) : m) + ':' + ('0' + s).slice(-2)
  }

  function human(seconds) {
    seconds = Math.round(seconds || 0)
    if (seconds < 60) return seconds + 's'
    var h = Math.floor(seconds / 3600)
    var m = Math.round((seconds % 3600) / 60)
    if (m === 60) { h++; m = 0 }
    return h ? h + 'h' + (m ? ('0' + m).slice(-2) : '') : m + 'min'
  }

  function total(video) {
    return Object.keys(video.steps).reduce(function (sum, k) { return sum + (video.skipped && video.skipped[k] ? 0 : video.steps[k] || 0) }, 0)
  }

  function shortName(name) {
    return String(name).replace(/^[^-]+ - /, '')
  }

  var REASONS = {
    contando: 'Contando',
    fora: 'Pausado: você saiu do Premiere',
    ocioso: 'Pausado: sem mexer no mouse/teclado',
    pausado: 'Pausado',
    'sem-projeto': 'Abra um projeto no Premiere'
  }

  // ---------- Render ----------
  function visible() {
    var view = document.querySelector('[data-view="tempo"]')
    return view && !view.hidden
  }

  function renderIfVisible() {
    if (visible()) render()
    renderChip()
  }

  function renderChip() {
    var chip = $('timer-chip')
    if (!chip) return
    var video = videoFor(live.project)
    var show = data.running && video
    chip.hidden = !show
    if (!show) return
    chip.classList.toggle('is-on', live.reason === 'contando')
    $('timer-chip-step').textContent = video.current
    $('timer-chip-time').textContent = clock(video.steps[video.current])
  }

  function renderClock() {
    renderChip()
    if (!visible()) return
    var video = videoFor(live.project)
    if (!video) return
    $('timer-step-time').textContent = clock(video.steps[video.current])
    $('timer-total').textContent = 'Total do vídeo: ' + clock(total(video))
    Array.prototype.forEach.call(document.querySelectorAll('.timer-step'), function (row) {
      var step = row.dataset.step
      var t = row.querySelector('.timer-step-t')
      if (t) t.textContent = video.skipped[step] ? '' : video.steps[step] ? human(video.steps[step]) : ''
    })
  }

  function render() {
    var video = videoFor(live.project)
    $('timer-video').textContent = video ? shortName(video.name) : 'Nenhum projeto aberto'
    $('timer-status').textContent = REASONS[live.reason] || ''
    $('timer-status').className = 'timer-status is-' + live.reason
    $('timer-step-name').textContent = video ? video.current : '—'
    $('timer-toggle').textContent = data.running ? 'Pausar' : (video && total(video) ? 'Continuar' : 'Iniciar')
    $('timer-toggle').classList.toggle('is-running', data.running)
    $('timer-toggle').disabled = !video
    $('timer-next').disabled = !video

    var list = $('timer-steps')
    list.innerHTML = ''
    data.steps.forEach(function (step) {
      var li = document.createElement('li')
      var skipped = !!(video && video.skipped[step])
      li.className = 'timer-step' + (video && video.current === step ? ' is-current' : '') + (video && video.done[step] ? ' is-done' : '') + (skipped ? ' is-skipped' : '')
      li.dataset.step = step
      var check = document.createElement('span')
      check.className = 'timer-step-check'
      check.textContent = skipped ? '–' : video && video.done[step] ? '✓' : ''
      var name = document.createElement('span')
      name.className = 'timer-step-n'
      name.textContent = step
      var t = document.createElement('span')
      t.className = 'timer-step-t'
      var skip = document.createElement('button')
      skip.type = 'button'
      skip.className = 'link timer-skip'
      skip.textContent = skipped ? 'Vou fazer' : 'Não faço'
      skip.title = skipped ? 'Voltar a contar esta etapa neste vídeo' : 'Pular esta etapa neste vídeo (fica fora do total e das médias)'
      skip.addEventListener('click', function (event) { event.stopPropagation(); toggleSkip(step) })
      li.appendChild(check)
      li.appendChild(name)
      li.appendChild(t)
      li.appendChild(skip)
      li.title = skipped ? 'Etapa pulada neste vídeo' : 'Mudar para esta etapa'
      li.addEventListener('click', function () { if (!skipped) switchStep(step) })
      list.appendChild(li)
    })
    renderClock()
    renderReport()
    $('timer-settings').hidden = !live.editing
    if (live.editing) {
      if (!live.settingsOpen) {
        live.settingsOpen = true
        $('timer-steps-edit').value = data.steps.join('\n')
        $('timer-idle').value = String(data.idleMinutes)
        live.offDraft = data.offSteps.slice()
        renderOffList()
      }
    } else {
      live.settingsOpen = false
    }
  }

  function editedSteps() {
    var seen = {}
    return $('timer-steps-edit').value.split(/\n|,/).map(function (s) { return s.trim() })
      .filter(function (s) { if (!s || seen[s]) return false; seen[s] = true; return true })
  }

  // Interruptores "Normalmente não faço", um por etapa da lista que está sendo editada.
  function renderOffList() {
    var box = $('timer-off-list')
    box.innerHTML = ''
    editedSteps().forEach(function (step) {
      var row = document.createElement('label')
      row.className = 'switch-row'
      var name = document.createElement('span')
      name.textContent = step
      var input = document.createElement('input')
      input.type = 'checkbox'
      input.setAttribute('role', 'switch')
      input.checked = live.offDraft.indexOf(step) !== -1
      input.addEventListener('change', function () {
        live.offDraft = live.offDraft.filter(function (s) { return s !== step })
        if (input.checked) live.offDraft.push(step)
      })
      row.appendChild(name)
      row.appendChild(input)
      box.appendChild(row)
    })
  }

  var MONTH_NAMES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
  var openHistory = {}
  var monthsShown = 3

  // Médias por etapa (só vídeos que fizeram a etapa) e histórico por mês.
  function renderReport() {
    var videos = Object.keys(data.videos).map(function (k) { return { key: k, v: data.videos[k] } }).filter(function (e) { return total(e.v) >= 60 })
    var box = $('timer-report')
    box.innerHTML = ''
    if (!videos.length) {
      var empty = document.createElement('small')
      empty.textContent = 'O histórico aparece depois do primeiro vídeo com tempo contado.'
      box.appendChild(empty)
      return
    }
    var avg = document.createElement('div')
    avg.className = 'timer-avg'
    var head = document.createElement('div')
    head.className = 'timer-avg-head'
    var sum = videos.reduce(function (a, e) { return a + total(e.v) }, 0)
    head.textContent = 'Média por vídeo: ' + human(sum / videos.length) + ' (' + videos.length + (videos.length === 1 ? ' vídeo)' : ' vídeos)')
    avg.appendChild(head)
    var max = 1
    var averages = data.steps.map(function (step) {
      var did = videos.filter(function (e) { return !e.v.skipped[step] && e.v.steps[step] > 0 })
      var value = did.length ? did.reduce(function (a, e) { return a + e.v.steps[step] }, 0) / did.length : 0
      max = Math.max(max, value)
      return { step: step, value: value }
    })
    averages.forEach(function (a) {
      if (!a.value) return
      var row = document.createElement('div')
      row.className = 'timer-bar'
      var label = document.createElement('span')
      label.textContent = a.step
      var track = document.createElement('i')
      var fill = document.createElement('b')
      fill.style.width = Math.max(4, (a.value / max) * 100) + '%'
      track.appendChild(fill)
      var value = document.createElement('span')
      value.textContent = human(a.value)
      row.appendChild(label)
      row.appendChild(track)
      row.appendChild(value)
      avg.appendChild(row)
    })
    box.appendChild(avg)

    // Histórico: agrupado pelo mês em que o vídeo foi concluído (ou mexido por último).
    var groups = {}
    videos.forEach(function (e) {
      var d = new Date(e.v.finished || e.v.updated || Date.now())
      var key = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2)
      ;(groups[key] = groups[key] || []).push(e)
    })
    var months = Object.keys(groups).sort().reverse()
    months.slice(0, monthsShown).forEach(function (key) {
      var list = groups[key].sort(function (a, b) { return (b.v.finished || b.v.updated) - (a.v.finished || a.v.updated) })
      var monthTotal = list.reduce(function (a, e) { return a + total(e.v) }, 0)
      var title = document.createElement('div')
      title.className = 'timer-month'
      var parts = key.split('-')
      title.textContent = MONTH_NAMES[Number(parts[1]) - 1] + ' ' + parts[0]
      var meta = document.createElement('span')
      meta.textContent = list.length + (list.length === 1 ? ' vídeo · ' : ' vídeos · ') + human(monthTotal)
      title.appendChild(meta)
      box.appendChild(title)
      var ol = document.createElement('ol')
      ol.className = 'timer-recent'
      list.forEach(function (e) {
        var li = document.createElement('li')
        li.className = 'timer-hist' + (openHistory[e.key] ? ' is-open' : '')
        var row = document.createElement('div')
        row.className = 'timer-hist-row'
        var n = document.createElement('span')
        n.textContent = (e.v.finished ? '✓ ' : '') + shortName(e.v.name)
        n.title = e.v.name + (e.v.finished ? '\nConcluído em ' + new Date(e.v.finished).toLocaleDateString('pt-BR') : '\nEm andamento')
        var t = document.createElement('span')
        t.textContent = human(total(e.v))
        row.appendChild(n)
        row.appendChild(t)
        li.appendChild(row)
        if (openHistory[e.key]) {
          var detail = document.createElement('div')
          detail.className = 'timer-hist-detail'
          data.steps.forEach(function (step) {
            var line = document.createElement('div')
            var a = document.createElement('span')
            a.textContent = step
            var b = document.createElement('span')
            b.textContent = e.v.skipped[step] ? 'não fez' : e.v.steps[step] ? human(e.v.steps[step]) : '—'
            line.appendChild(a)
            line.appendChild(b)
            detail.appendChild(line)
          })
          li.appendChild(detail)
        }
        row.addEventListener('click', function () {
          openHistory[e.key] = !openHistory[e.key]
          renderReport()
        })
        ol.appendChild(li)
      })
      box.appendChild(ol)
    })
    if (months.length > monthsShown) {
      var more = document.createElement('button')
      more.type = 'button'
      more.className = 'link'
      more.textContent = 'Ver meses anteriores'
      more.addEventListener('click', function () { monthsShown += 6; renderReport() })
      box.appendChild(more)
    }
    var where = document.createElement('small')
    where.className = 'timer-where'
    where.textContent = 'Guardado em ' + (dataFile().indexOf('OneDrive') !== -1 ? 'OneDrive › Vídeos › SRTX' : 'este computador') + '.'
    box.appendChild(where)
  }

  // ---------- Ações ----------
  function toggle() {
    data.running = !data.running
    live.lastTick = Date.now()
    live.idleCounted = 0
    live.dirty = true
    save()
    tick()
    render()
  }

  function switchStep(step) {
    var video = videoFor(live.project)
    if (!video) return
    video.current = step
    video.updated = Date.now()
    live.dirty = true
    save()
    render()
  }

  function nextStep() {
    var video = videoFor(live.project)
    if (!video) return
    video.done[video.current] = true
    video.updated = Date.now()
    var next = pendingSteps(video)[0]
    if (next) {
      video.current = next
      if (!data.running) data.running = true
    } else {
      data.running = false
      video.finished = Date.now()
      if (window.SRTXApp) window.SRTXApp.notice('Vídeo concluído em ' + human(total(video)) + '. Está no histórico da aba Tempo.', 'ok')
    }
    live.dirty = true
    save()
    render()
  }

  function pendingSteps(video) {
    var index = data.steps.indexOf(video.current)
    return data.steps.slice(index + 1).concat(data.steps.slice(0, index + 1))
      .filter(function (s) { return !video.done[s] && !video.skipped[s] })
  }

  function toggleSkip(step) {
    var video = videoFor(live.project)
    if (!video) return
    if (video.skipped[step]) {
      delete video.skipped[step]
      delete video.finished
    } else {
      video.skipped[step] = true
      delete video.done[step]
      if (video.current === step) {
        var next = pendingSteps(video)[0]
        if (next) video.current = next
      }
    }
    video.updated = Date.now()
    live.dirty = true
    save()
    render()
  }

  function saveSettings() {
    var steps = editedSteps()
    if (!steps.length) return
    data.steps = steps
    var before = data.offSteps
    data.offSteps = live.offDraft.filter(function (s) { return steps.indexOf(s) !== -1 })
    data.idleMinutes = Number($('timer-idle').value) || 3
    // Etapa recém-marcada como "não faço" já sai do vídeo aberto, se ainda não tem tempo nela.
    var video = videoFor(live.project)
    if (video && !video.finished) {
      data.offSteps.forEach(function (s) {
        if (before.indexOf(s) === -1 && !(video.steps[s] >= 1) && !video.done[s]) video.skipped[s] = true
      })
      if (video.skipped[video.current]) {
        var next = pendingSteps(video)[0]
        if (next) video.current = next
      }
      video.updated = Date.now()
    }
    live.editing = false
    live.dirty = true
    save()
    render()
  }

  function resetVideo() {
    var video = videoFor(live.project)
    if (!video || !window.confirm('Zerar o tempo de “' + shortName(video.name) + '”?')) return
    video.steps = {}
    video.done = {}
    video.skipped = {}
    delete video.offApplied
    delete video.finished
    video.updated = Date.now()
    video.current = data.steps[0]
    applyOffSteps(video)
    live.dirty = true
    save()
    render()
  }

  function bind() {
    $('timer-steps-edit').addEventListener('input', renderOffList)
    $('timer-toggle').addEventListener('click', toggle)
    $('timer-next').addEventListener('click', nextStep)
    $('timer-edit').addEventListener('click', function () { live.editing = !live.editing; render() })
    $('timer-settings-save').addEventListener('click', saveSettings)
    $('timer-settings-cancel').addEventListener('click', function () { live.editing = false; render() })
    $('timer-reset').addEventListener('click', resetVideo)
    $('timer-chip').addEventListener('click', function () {
      var tab = document.querySelector('[data-tab="tempo"]')
      if (tab) tab.click()
    })
    window.addEventListener('beforeunload', function () {
      save()
      stopWatcher()
    })
  }

  load()
  bind()
  if (host.available) startWatcher()
  refreshProject()
  setInterval(tick, 1000)
  setInterval(refreshProject, 5000)
  setInterval(save, 10000)
  setTimeout(renderChip, 500)

  window.SRTXTimer = { show: function () { refreshProject(); render() }, hide: function () {} }
})()
