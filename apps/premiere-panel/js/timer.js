/* Aba Tempo: cronômetro por etapa de cada vídeo (D-033).
 * - O vídeo é o projeto aberto no Premiere (detectado sozinho).
 * - Conta só enquanto um programa de edição está na frente (Premiere, After Effects,
 *   Audition, Media Encoder, Photoshop) e você mexeu no mouse/teclado nos últimos
 *   N minutos. Ao ficar parado, o tempo parado é descontado.
 * - Tudo fica em <dados do usuário>/SRTX/tempo.json.
 * Sinais do sistema, sem permissão extra: no Mac `lsappinfo` (programa na frente) e
 * `ioreg` (tempo parado); no Windows um PowerShell que fica aberto e lê os dois. */
(function () {
  'use strict'

  var host = window.SRTXHost
  var fs = host.nodeRequire('fs')
  var path = host.nodeRequire('path')
  var os = host.nodeRequire('os')
  var childProcess = host.nodeRequire('child_process')

  var DEFAULT_STEPS = ['Decupagem', 'Corte', 'Legenda', 'Sound design', 'Cor', 'Exportação']
  var EDIT_APPS = /premiere|after effects|audition|media encoder|photoshop/i

  var data = {
    steps: DEFAULT_STEPS.slice(),
    idleMinutes: 3,
    running: false,
    videos: {} // chave = caminho do projeto: {name, steps: {etapa: segundos}, done: {etapa: true}, current, updated}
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

  function dataFile() {
    var dir = path.join(userDataDir(), 'SRTX')
    try { fs.mkdirSync(dir, { recursive: true }) } catch (error) {}
    return path.join(dir, 'tempo.json')
  }

  function load() {
    if (!fs) return
    try {
      var saved = JSON.parse(fs.readFileSync(dataFile(), 'utf8'))
      if (saved && saved.steps && saved.steps.length) data.steps = saved.steps
      if (saved && saved.idleMinutes) data.idleMinutes = saved.idleMinutes
      if (saved && saved.videos) data.videos = saved.videos
      data.running = !!(saved && saved.running)
    } catch (error) {}
  }

  function save() {
    if (!fs || !live.dirty) return
    live.dirty = false
    try {
      var tmp = dataFile() + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify(data, null, 1))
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
      live.project = { path: 'demo', name: 'Vídeo de demonstração' }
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
        live.project = { path: projectPath, name: name }
        renderIfVisible()
      }
    }).catch(function () {})
  }

  function videoFor(project) {
    if (!project) return null
    var v = data.videos[project.path]
    if (!v) {
      v = data.videos[project.path] = { name: project.name, steps: {}, done: {}, current: data.steps[0], updated: Date.now() }
      live.dirty = true
    }
    if (data.steps.indexOf(v.current) === -1) v.current = data.steps[0]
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
    return Object.keys(video.steps).reduce(function (sum, k) { return sum + (video.steps[k] || 0) }, 0)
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
      if (t) t.textContent = video.steps[step] ? human(video.steps[step]) : ''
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
      li.className = 'timer-step' + (video && video.current === step ? ' is-current' : '') + (video && video.done[step] ? ' is-done' : '')
      li.dataset.step = step
      var check = document.createElement('span')
      check.className = 'timer-step-check'
      check.textContent = video && video.done[step] ? '✓' : ''
      var name = document.createElement('span')
      name.className = 'timer-step-n'
      name.textContent = step
      var t = document.createElement('span')
      t.className = 'timer-step-t'
      li.appendChild(check)
      li.appendChild(name)
      li.appendChild(t)
      li.title = 'Mudar para esta etapa'
      li.addEventListener('click', function () { switchStep(step) })
      list.appendChild(li)
    })
    renderClock()
    renderReport()
    $('timer-settings').hidden = !live.editing
    if (live.editing) {
      $('timer-steps-edit').value = data.steps.join('\n')
      $('timer-idle').value = String(data.idleMinutes)
    }
  }

  // Médias por etapa entre os vídeos com tempo e a lista dos últimos vídeos.
  function renderReport() {
    var videos = Object.keys(data.videos).map(function (k) { return data.videos[k] }).filter(function (v) { return total(v) >= 60 })
    var box = $('timer-report')
    box.innerHTML = ''
    if (!videos.length) {
      var empty = document.createElement('small')
      empty.textContent = 'As médias aparecem depois do primeiro vídeo com tempo contado.'
      box.appendChild(empty)
      return
    }
    var avg = document.createElement('div')
    avg.className = 'timer-avg'
    var head = document.createElement('div')
    head.className = 'timer-avg-head'
    var totals = videos.map(total)
    head.textContent = 'Média por vídeo: ' + human(totals.reduce(function (a, b) { return a + b }, 0) / videos.length) + ' (' + videos.length + (videos.length === 1 ? ' vídeo)' : ' vídeos)')
    avg.appendChild(head)
    var max = 1
    var averages = data.steps.map(function (step) {
      var with_ = videos.filter(function (v) { return v.steps[step] > 0 })
      var value = with_.length ? with_.reduce(function (a, v) { return a + v.steps[step] }, 0) / with_.length : 0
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

    var recent = document.createElement('ol')
    recent.className = 'timer-recent'
    videos.sort(function (a, b) { return b.updated - a.updated }).slice(0, 8).forEach(function (v) {
      var li = document.createElement('li')
      var n = document.createElement('span')
      n.textContent = shortName(v.name)
      n.title = v.name
      var t = document.createElement('span')
      t.textContent = human(total(v))
      li.appendChild(n)
      li.appendChild(t)
      recent.appendChild(li)
    })
    box.appendChild(recent)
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
    live.dirty = true
    save()
    render()
  }

  function nextStep() {
    var video = videoFor(live.project)
    if (!video) return
    video.done[video.current] = true
    var index = data.steps.indexOf(video.current)
    var next = data.steps.slice(index + 1).concat(data.steps.slice(0, index)).filter(function (s) { return !video.done[s] })[0]
    if (next) {
      video.current = next
      if (!data.running) data.running = true
    } else {
      data.running = false
      if (window.SRTXApp) window.SRTXApp.notice('Vídeo concluído em ' + human(total(video)) + '.', 'ok')
    }
    live.dirty = true
    save()
    render()
  }

  function saveSettings() {
    var steps = $('timer-steps-edit').value.split(/\n|,/).map(function (s) { return s.trim() }).filter(Boolean)
    if (!steps.length) return
    var seen = {}
    data.steps = steps.filter(function (s) { if (seen[s]) return false; seen[s] = true; return true })
    data.idleMinutes = Number($('timer-idle').value) || 3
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
    video.current = data.steps[0]
    live.dirty = true
    save()
    render()
  }

  function bind() {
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
      live.dirty = true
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
