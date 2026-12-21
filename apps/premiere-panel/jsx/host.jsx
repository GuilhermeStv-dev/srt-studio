/* SRTX — lado ExtendScript do painel (D-021).
 * Só conversa com o Premiere: informações da sequência, exportar áudio,
 * importar o SRT como trilha de legendas e mover a agulha.
 * Toda função devolve uma string JSON: {"ok":true,...} ou {"ok":false,"error":"..."}.
 */

var SRTX_TICKS_PER_SECOND = 254016000000;

function srtx_quote(value) {
  var text = String(value);
  var out = '"';
  for (var i = 0; i < text.length; i++) {
    var c = text.charAt(i);
    var code = text.charCodeAt(i);
    if (c === '"' || c === '\\') out += '\\' + c;
    else if (c === '\n') out += '\\n';
    else if (c === '\r') out += '\\r';
    else if (c === '\t') out += '\\t';
    else if (code < 32) out += '\\u' + ('0000' + code.toString(16)).slice(-4);
    else out += c;
  }
  return out + '"';
}

// ExtendScript do Premiere não tem JSON nativo: serializador mínimo.
function srtx_json(value) {
  if (value === null || value === undefined) return 'null';
  var type = typeof value;
  if (type === 'number') return isFinite(value) ? String(value) : 'null';
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type === 'string') return srtx_quote(value);
  if (value instanceof Array) {
    var items = [];
    for (var i = 0; i < value.length; i++) items.push(srtx_json(value[i]));
    return '[' + items.join(',') + ']';
  }
  var parts = [];
  for (var key in value) {
    if (value.hasOwnProperty(key)) parts.push(srtx_quote(key) + ':' + srtx_json(value[key]));
  }
  return '{' + parts.join(',') + '}';
}

function srtx_fail(error) {
  return srtx_json({ ok: false, error: String(error && error.message ? error.message : error) });
}

function srtx_seconds(time) {
  if (!time) return 0;
  if (time.seconds !== undefined) return Number(time.seconds);
  return Number(time.ticks) / SRTX_TICKS_PER_SECOND;
}

function srtx_projectFolder() {
  var projectPath = app.project && app.project.path ? String(app.project.path) : '';
  if (!projectPath) return '';
  var file = new File(projectPath);
  return file.parent ? file.parent.fsName : '';
}

function srtx_sequenceInfo() {
  try {
    var seq = app.project ? app.project.activeSequence : null;
    if (!seq) return srtx_json({ ok: true, sequence: null });
    var inPoint = srtx_seconds(seq.getInPointAsTime ? seq.getInPointAsTime() : null);
    var outPoint = srtx_seconds(seq.getOutPointAsTime ? seq.getOutPointAsTime() : null);
    var duration = srtx_seconds(seq.end);
    // In/Out não definidos voltam como valores de sentinela: normaliza para a sequência inteira.
    if (!(inPoint >= 0) || !(outPoint > inPoint)) {
      inPoint = 0;
      outPoint = duration;
    }
    return srtx_json({
      ok: true,
      sequence: {
        id: String(seq.sequenceID),
        name: String(seq.name),
        duration: duration,
        inPoint: inPoint,
        outPoint: outPoint,
        width: Number(seq.frameSizeHorizontal) || 1920,
        height: Number(seq.frameSizeVertical) || 1080
      },
      projectFolder: srtx_projectFolder(),
      appPath: String(app.path)
    });
  } catch (error) {
    return srtx_fail(error);
  }
}

// Renderiza o áudio da sequência ativa num WAV, de forma síncrona.
// range: "all" (sequência inteira) ou "inout" (entre In e Out).
function srtx_exportAudio(outputPath, presetPath, range) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return srtx_fail('Nenhuma sequência aberta');
    var preset = new File(presetPath);
    if (!preset.exists) return srtx_fail('Preset de áudio não encontrado: ' + presetPath);
    // 0 = sequência inteira, 1 = de In até Out. Sem In/Out definidos o Premiere
    // devolve um valor de "não definido" (~ -360000 s): aí vale a sequência inteira.
    var inPoint = srtx_seconds(seq.getInPointAsTime());
    var outPoint = srtx_seconds(seq.getOutPointAsTime());
    var validRange = range === 'inout' && inPoint >= 0 && outPoint > inPoint;
    var workArea = validRange ? 1 : 0;
    var offset = validRange ? inPoint : 0;
    var result = seq.exportAsMediaDirect(outputPath, preset.fsName, workArea);
    var output = new File(outputPath);
    if (!output.exists) return srtx_fail('O Premiere não gerou o áudio (' + result + ')');
    return srtx_json({ ok: true, path: output.fsName, offset: offset });
  } catch (error) {
    return srtx_fail(error);
  }
}

function srtx_findBin(name) {
  var root = app.project.rootItem;
  for (var i = 0; i < root.children.numItems; i++) {
    var child = root.children[i];
    if (child && child.type === ProjectItemType.BIN && child.name === name) return child;
  }
  return root.createBin(name);
}

function srtx_findImported(bin, srtPath) {
  var wanted = new File(srtPath).fsName.toLowerCase();
  for (var i = bin.children.numItems - 1; i >= 0; i--) {
    var item = bin.children[i];
    try {
      if (item && item.getMediaPath && String(new File(item.getMediaPath()).fsName).toLowerCase() === wanted) return item;
    } catch (ignored) {}
  }
  return null;
}

// Importa o SRT gerado pelo engine e cria a trilha de legendas na sequência ativa.
function srtx_insertCaptions(srtPath, startSeconds) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return srtx_fail('Nenhuma sequência aberta');
    var bin = srtx_findBin('SRTX Legendas');
    var imported = app.project.importFiles([srtPath], true, bin, false);
    if (!imported) return srtx_fail('O Premiere recusou o arquivo de legendas');
    var item = srtx_findImported(bin, srtPath);
    if (!item) return srtx_fail('Arquivo importado, mas não encontrado no projeto');
    var format = typeof Sequence !== 'undefined' && Sequence.CAPTION_FORMAT_SUBTITLE !== undefined
      ? Sequence.CAPTION_FORMAT_SUBTITLE
      : undefined;
    var created = format === undefined
      ? seq.createCaptionTrack(item, Number(startSeconds) || 0)
      : seq.createCaptionTrack(item, Number(startSeconds) || 0, format);
    if (created === false) return srtx_fail('Não foi possível criar a trilha de legendas');
    return srtx_json({ ok: true, item: String(item.name) });
  } catch (error) {
    return srtx_fail(error);
  }
}

// ---------- Legendas como clipes de texto (MOGRT) — D-028 ----------

function srtx_parse(text) {
  // ExtendScript não tem JSON.parse. Antes do eval, a validação do json2.js garante
  // que o texto é só JSON (strings, números, true/false/null, [], {}), nunca código.
  // Os textos vêm do próprio painel (JSON.stringify) ou do parâmetro do MOGRT.
  var source = String(text);
  var cleaned = source
    .replace(/\\(?:["\\\/bfnrt]|u[0-9a-fA-F]{4})/g, '@')
    .replace(/"[^"\\\n\r]*"|true|false|null|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?/g, ']')
    .replace(/(?:^|:|,)(?:\s*\[)+/g, '');
  if (!/^[\],:{}\s]*$/.test(cleaned)) throw new Error('Dados inválidos para o Premiere');
  return eval('(' + source + ')');
}

function srtx_videoTrackFree(track, from, to) {
  for (var i = 0; i < track.clips.numItems; i++) {
    var clip = track.clips[i];
    if (srtx_seconds(clip.start) < to && srtx_seconds(clip.end) > from) return false;
  }
  return true;
}

// Escolhe a trilha de vídeo para as legendas: a mais alta livre em todo o trecho;
// se nenhuma estiver livre, cria uma trilha nova no topo.
function srtx_prepareGraphicTrack(from, to) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return srtx_fail('Nenhuma sequência aberta');
    for (var t = seq.videoTracks.numTracks - 1; t >= 1; t--) {
      var track = seq.videoTracks[t];
      if (!track.isLocked() && srtx_videoTrackFree(track, Number(from), Number(to))) {
        return srtx_json({ ok: true, track: t });
      }
    }
    app.enableQE();
    var before = seq.videoTracks.numTracks;
    qe.project.getActiveSequence().addTracks(1, before, 0);
    if (seq.videoTracks.numTracks <= before) return srtx_fail('Não consegui criar uma trilha de vídeo. Crie uma vazia acima do vídeo e tente de novo.');
    return srtx_json({ ok: true, track: seq.videoTracks.numTracks - 1, created: true });
  } catch (error) {
    return srtx_fail(error);
  }
}

// Troca o texto de um clipe de modelo feito no After Effects: o campo de texto
// exposto vem como JSON com "textEditValue" (e o estilo junto, que fica intacto).
// Modelos feitos no Premiere não têm esse campo (getMGTComponent devolve null).
function srtx_setMogrtText(clip, text) {
  var component = clip.getMGTComponent();
  if (!component) return false;
  var chosen = null;
  for (var i = 0; i < component.properties.numItems; i++) {
    var param = component.properties[i];
    var value;
    try { value = param.getValue(); } catch (ignored) { continue; }
    if (typeof value !== 'string' || value.indexOf('textEditValue') === -1) continue;
    if (!chosen || param.displayName === 'Legenda') chosen = { param: param, value: value };
    if (param.displayName === 'Legenda') break;
  }
  if (!chosen) return false;
  var parsed = srtx_parse(chosen.value);
  parsed.textEditValue = text;
  return chosen.param.setValue(srtx_json(parsed), true) !== false;
}

// Insere um lote de legendas: [{t: texto, s: início, e: fim}] em segundos de sequência.
function srtx_insertGraphicCaptions(mogrtPath, captionsJson, trackIndex) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return srtx_fail('Nenhuma sequência aberta');
    var file = new File(mogrtPath);
    if (!file.exists) return srtx_fail('Modelo não encontrado: ' + mogrtPath);
    var captions = srtx_parse(captionsJson);
    var track = Number(trackIndex);
    var inserted = 0;
    var textFailed = 0;
    for (var i = 0; i < captions.length; i++) {
      var cue = captions[i];
      var ticks = String(Math.round(Number(cue.s) * SRTX_TICKS_PER_SECOND));
      var clip = seq.importMGT(file.fsName, ticks, track, 0);
      if (!clip) continue;
      inserted++;
      try {
        var end = new Time();
        end.seconds = Number(cue.e);
        clip.end = end;
      } catch (ignored) {}
      if (!srtx_setMogrtText(clip, String(cue.t))) textFailed++;
    }
    return srtx_json({ ok: true, inserted: inserted, textFailed: textFailed });
  } catch (error) {
    return srtx_fail(error);
  }
}

// ---------- Sound design: inserir efeito/música na agulha ----------

function srtx_audioTrackCount() {
  try {
    var seq = app.project.activeSequence;
    return srtx_json({ ok: true, count: seq ? seq.audioTracks.numTracks : 0 });
  } catch (error) {
    return srtx_fail(error);
  }
}

function srtx_trackIsFree(track, from, to) {
  for (var i = 0; i < track.clips.numItems; i++) {
    var clip = track.clips[i];
    if (srtx_seconds(clip.start) < to && srtx_seconds(clip.end) > from) return false;
  }
  return true;
}

// Coloca o som na agulha sem empurrar nada (overwrite), na trilha escolhida ou na
// primeira trilha de áudio livre durante a duração do som (trackIndex = -1).
function srtx_insertSound(path, trackIndex, duration) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return srtx_fail('Nenhuma sequência aberta');
    var file = new File(path);
    if (!file.exists) return srtx_fail('Arquivo não encontrado: ' + path);
    var bin = srtx_findBin('SRTX Sound');
    var item = srtx_findImported(bin, path);
    if (!item) {
      app.project.importFiles([file.fsName], true, bin, false);
      item = srtx_findImported(bin, path);
    }
    if (!item) return srtx_fail('Não foi possível importar o som');

    var at = srtx_seconds(seq.getPlayerPosition());
    var length = Math.max(0.1, Number(duration) || 1);
    var index = Number(trackIndex);
    if (index < 0) {
      index = -1;
      for (var t = 0; t < seq.audioTracks.numTracks; t++) {
        var candidate = seq.audioTracks[t];
        if (!candidate.isLocked() && srtx_trackIsFree(candidate, at, at + length)) {
          index = t;
          break;
        }
      }
      if (index < 0) return srtx_fail('Nenhuma trilha de áudio livre na agulha. Crie uma trilha ou escolha uma no seletor.');
    }
    if (index >= seq.audioTracks.numTracks) return srtx_fail('A trilha A' + (index + 1) + ' não existe nesta sequência');
    var track = seq.audioTracks[index];
    if (track.isLocked()) return srtx_fail('A trilha A' + (index + 1) + ' está travada');
    track.overwriteClip(item, at);
    return srtx_json({ ok: true, track: index + 1, at: at, name: String(item.name) });
  } catch (error) {
    return srtx_fail(error);
  }
}

// ---------- Biblioteca: inserir animação/vídeo na agulha ----------

function srtx_videoTrackCount() {
  try {
    var seq = app.project.activeSequence;
    return srtx_json({ ok: true, count: seq ? seq.videoTracks.numTracks : 0 });
  } catch (error) {
    return srtx_fail(error);
  }
}

// A trilha serve se o vídeo estiver livre no trecho e, quando o arquivo tem som,
// se a trilha de áudio de mesmo número (para onde o Premiere manda o som) também estiver.
function srtx_assetTrackFits(seq, index, from, to, hasAudio) {
  var video = seq.videoTracks[index];
  if (!video || video.isLocked() || !srtx_trackIsFree(video, from, to)) return false;
  if (!hasAudio) return true;
  var audio = seq.audioTracks[index];
  if (!audio) return false;
  return !audio.isLocked() && srtx_trackIsFree(audio, from, to);
}

// Coloca o arquivo na agulha sem empurrar nada (overwrite). trackIndex = -1 escolhe
// a primeira trilha livre acima da V1; se nenhuma servir, cria uma trilha nova no topo.
// Nunca usa a V1 sozinho, para não cobrir o vídeo principal.
function srtx_insertAsset(path, trackIndex, duration, hasAudio) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return srtx_fail('Nenhuma sequência aberta');
    var file = new File(path);
    if (!file.exists) return srtx_fail('Arquivo não encontrado: ' + path);
    var bin = srtx_findBin('SRTX Biblioteca');
    var item = srtx_findImported(bin, path);
    if (!item) {
      app.project.importFiles([file.fsName], true, bin, false);
      item = srtx_findImported(bin, path);
    }
    if (!item) return srtx_fail('Não foi possível importar o arquivo');

    var at = srtx_seconds(seq.getPlayerPosition());
    var length = Math.max(0.1, Number(duration) || 5);
    var withAudio = hasAudio === true || hasAudio === 'true';
    var index = Number(trackIndex);
    var created = false;

    if (index < 0) {
      index = -1;
      for (var t = 1; t < seq.videoTracks.numTracks; t++) {
        if (srtx_assetTrackFits(seq, t, at, at + length, withAudio)) {
          index = t;
          break;
        }
      }
      if (index < 0) {
        app.enableQE();
        var videoBefore = seq.videoTracks.numTracks;
        var audioBefore = seq.audioTracks.numTracks;
        // Uma trilha de vídeo no topo e, se o arquivo tem som, uma de áudio no fim.
        if (withAudio) qe.project.getActiveSequence().addTracks(1, videoBefore, 1, 1, audioBefore, 0, 0);
        else qe.project.getActiveSequence().addTracks(1, videoBefore, 0);
        if (seq.videoTracks.numTracks <= videoBefore) {
          return srtx_fail('Não consegui criar uma trilha de vídeo. Crie uma vazia ou escolha uma no seletor.');
        }
        index = seq.videoTracks.numTracks - 1;
        created = true;
        if (withAudio && !srtx_assetTrackFits(seq, index, at, at + length, true)) {
          return srtx_fail('Criei a V' + (index + 1) + ', mas a A' + (index + 1) + ' não está livre para o som. Escolha a trilha no seletor.');
        }
      }
    } else {
      if (index >= seq.videoTracks.numTracks) return srtx_fail('A trilha V' + (index + 1) + ' não existe nesta sequência');
      if (seq.videoTracks[index].isLocked()) return srtx_fail('A trilha V' + (index + 1) + ' está travada');
      if (withAudio) {
        var target = seq.audioTracks[index];
        if (target && !target.isLocked() && !srtx_trackIsFree(target, at, at + length)) {
          return srtx_fail('O som deste arquivo iria por cima do que está na A' + (index + 1) + '. Escolha outra trilha ou “Livre (auto)”.');
        }
      }
    }

    seq.videoTracks[index].overwriteClip(item, at);
    return srtx_json({ ok: true, track: index + 1, at: at, created: created, name: String(item.name) });
  } catch (error) {
    return srtx_fail(error);
  }
}

// ---------- Biblioteca: modelos salvos do próprio Premiere (D-029) ----------
// Salvar: os clipes selecionados viram uma sequência só com eles (efeitos, camadas de
// ajuste, MOGRT e áudio intactos), com a trilha mais baixa na V1/A1, exportada num .prproj.
// Inserir: importa essa sequência, sobe os clipes para trilhas livres acima da V1/A1,
// e o painel faz ⌘C nela e ⌘V na agulha da sequência de trabalho (o Premiere cola
// cada clipe na mesma trilha de onde copiou).

function srtx_eachClip(seq, fn) {
  for (var t = 0; t < seq.videoTracks.numTracks; t++) {
    var vc = seq.videoTracks[t].clips;
    for (var i = vc.numItems - 1; i >= 0; i--) fn(vc[i], 'v', t);
  }
  for (var a = 0; a < seq.audioTracks.numTracks; a++) {
    var ac = seq.audioTracks[a].clips;
    for (var j = ac.numItems - 1; j >= 0; j--) fn(ac[j], 'a', a);
  }
}

function srtx_findSequence(id) {
  var seqs = app.project.sequences;
  for (var i = 0; i < seqs.numSequences; i++) if (String(seqs[i].sequenceID) === String(id)) return seqs[i];
  return null;
}

function srtx_restoreInOut(seq, oldIn, oldOut) {
  if (oldIn >= 0 && oldOut > oldIn) {
    seq.setInPoint(oldIn);
    seq.setOutPoint(oldOut);
  } else {
    seq.setInPoint(0);
    seq.setOutPoint(srtx_seconds(seq.end));
  }
}

// Move os clipes da sequência ativa (via QE) dv trilhas de vídeo e da trilhas de áudio.
function srtx_shiftTracks(dv, da) {
  app.enableQE();
  var qs = qe.project.getActiveSequence();
  var groups = [];
  var t, i, item, items;
  if (dv) {
    for (t = 0; t < qs.numVideoTracks; t++) {
      items = [];
      var vt = qs.getVideoTrackAt(t);
      for (i = 0; i < vt.numItems; i++) {
        item = vt.getItemAt(i);
        if (item && item.type !== 'Empty') items.push(item);
      }
      groups.push(items);
    }
    // Subindo: começa pelas trilhas de cima; descendo: pelas de baixo.
    if (dv > 0) groups.reverse();
    for (t = 0; t < groups.length; t++) for (i = 0; i < groups[t].length; i++) groups[t][i].moveToTrack(dv, 0, '0');
  }
  if (da) {
    groups = [];
    for (t = 0; t < qs.numAudioTracks; t++) {
      items = [];
      var at = qs.getAudioTrackAt(t);
      for (i = 0; i < at.numItems; i++) {
        item = at.getItemAt(i);
        if (item && item.type !== 'Empty') items.push(item);
      }
      groups.push(items);
    }
    if (da > 0) groups.reverse();
    for (t = 0; t < groups.length; t++) for (i = 0; i < groups[t].length; i++) groups[t][i].moveToTrack(0, da, '0');
  }
}

function srtx_ensureTracks(seq, videoCount, audioCount) {
  var addV = Math.max(0, videoCount - seq.videoTracks.numTracks);
  var addA = Math.max(0, audioCount - seq.audioTracks.numTracks);
  if (!addV && !addA) return;
  app.enableQE();
  var qs = qe.project.getActiveSequence();
  if (addV) qs.addTracks(addV, seq.videoTracks.numTracks, 0);
  if (addA) qs.addTracks(0, seq.videoTracks.numTracks, addA, 1, seq.audioTracks.numTracks);
}

// Exporta `count` quadros da sequência ativa entre from e to (segundos), como
// <base>.f1.png … <base>.fN.png, para o painel montar a miniatura animada.
function srtx_exportFrames(base, from, to, count) {
  var n = Math.max(1, Number(count) || 1);
  app.enableQE();
  var qs = qe.project.getActiveSequence();
  var made = 0;
  for (var i = 0; i < n; i++) {
    var t = n === 1 ? (from + to) / 2 : from + ((to - from) * (i + 0.5)) / n;
    try { if (qs.exportFramePNG(String(Math.round(t * SRTX_TICKS_PER_SECOND)), base + '.f' + (i + 1)) === true) made++; } catch (ignored) {}
  }
  return made;
}

function srtx_saveSelection(prprojPath, thumbBase, frames) {
  var seq = app.project.activeSequence;
  if (!seq) return srtx_fail('Nenhuma sequência aberta');
  var playheadAbs = srtx_seconds(seq.getPlayerPosition());
  var picked = [];
  var from = Infinity;
  var to = -Infinity;
  srtx_eachClip(seq, function (clip, kind, track) {
    if (!clip.isSelected()) return;
    var start = srtx_seconds(clip.start);
    var end = srtx_seconds(clip.end);
    picked.push({ kind: kind, track: track, start: start, name: String(clip.name) });
    if (start < from) from = start;
    if (end > to) to = end;
  });
  if (!picked.length) return srtx_fail('Selecione na timeline os clipes do modelo (clique e arraste ou ⌘+clique).');

  var minV = 999, maxV = -1, minA = 999, maxA = -1;
  for (var p = 0; p < picked.length; p++) {
    if (picked[p].kind === 'v') { minV = Math.min(minV, picked[p].track); maxV = Math.max(maxV, picked[p].track); }
    else { minA = Math.min(minA, picked[p].track); maxA = Math.max(maxA, picked[p].track); }
  }

  var original = seq.sequenceID;
  var oldIn = srtx_seconds(seq.getInPointAsTime());
  var oldOut = srtx_seconds(seq.getOutPointAsTime());
  var sub = null;
  try {
    seq.setInPoint(from);
    seq.setOutPoint(to);
    sub = seq.createSubsequence(true);
  } finally {
    srtx_restoreInOut(seq, oldIn, oldOut);
  }
  if (!sub) return srtx_fail('O Premiere não conseguiu separar os clipes selecionados');

  try {
    // Tira da sequência nova tudo o que não estava selecionado.
    srtx_eachClip(sub, function (clip, kind, track) {
      var start = srtx_seconds(clip.start) + from;
      for (var k = 0; k < picked.length; k++) {
        var c = picked[k];
        if (c.kind === kind && c.track === track && Math.abs(c.start - start) < 0.02 && c.name === String(clip.name)) return;
      }
      clip.remove(false, false);
    });
    app.project.openSequence(sub.sequenceID);
    srtx_shiftTracks(maxV >= 0 ? -minV : 0, maxA >= 0 ? -minA : 0);
    var thumb = false;
    if (thumbBase && Number(frames) > 1) {
      try { thumb = srtx_exportFrames(thumbBase, 0, to - from, frames) > 0; } catch (ignoredFrames) {}
    } else if (thumbBase) {
      try {
        app.enableQE();
        var mid = Math.round(((to - from) / 2) * SRTX_TICKS_PER_SECOND);
        thumb = qe.project.getActiveSequence().exportFramePNG(String(mid), thumbBase) === true;
      } catch (ignored) {}
    }
    var exported = sub.exportAsProject(prprojPath);
    if (!exported || !new File(prprojPath).exists) throw new Error('O Premiere não conseguiu salvar o modelo');
    var info = {
      ok: true,
      sequenceId: String(sub.sequenceID),
      duration: to - from,
      videoTracks: maxV >= 0 ? maxV - minV + 1 : 0,
      audioTracks: maxA >= 0 ? maxA - minA + 1 : 0,
      clips: picked.length,
      thumb: thumb,
      from: from,
      // Agulha dentro da seleção = pico escolhido pelo usuário (Transições).
      peak: playheadAbs > from && playheadAbs < to ? playheadAbs - from : null,
      width: Number(seq.frameSizeHorizontal) || 0,
      height: Number(seq.frameSizeVertical) || 0
    };
    app.project.deleteSequence(sub);
    app.project.openSequence(original);
    return srtx_json(info);
  } catch (error) {
    try { app.project.deleteSequence(sub); } catch (ignored) {}
    try { app.project.openSequence(original); } catch (ignored2) {}
    return srtx_fail(error);
  }
}

// Primeira trilha (a partir de `first`) com `count` trilhas seguidas livres no trecho.
function srtx_freeBase(tracks, first, count, from, to) {
  if (!count) return first;
  for (var b = first; b < 99; b++) {
    var fits = true;
    for (var k = b; k < b + count && k < tracks.numTracks; k++) {
      if (tracks[k].isLocked() || !srtx_trackIsFree(tracks[k], from, to)) { fits = false; break; }
    }
    if (fits) return b;
  }
  return -1;
}

// offset (Transições, D-035): o modelo começa `offset` segundos antes da agulha, para o
// pico cair nela. aboveAll: as trilhas de vídeo ficam acima de tudo o que há no trecho.
function srtx_prepareTemplate(prprojPath, sequenceId, videoTracks, audioTracks, duration, minVideo, offset, aboveAll) {
  try {
    var target = app.project.activeSequence;
    if (!target) return srtx_fail('Nenhuma sequência aberta');
    if (!new File(prprojPath).exists) return srtx_fail('Modelo não encontrado: ' + prprojPath);
    var nv = Number(videoTracks) || 0;
    var na = Number(audioTracks) || 0;
    var playhead = srtx_seconds(target.getPlayerPosition());
    var at = playhead - (Number(offset) || 0);
    var clamped = false;
    if (at < 0) { at = 0; clamped = true; }
    var end = at + Math.max(0.1, Number(duration) || 1);
    var first = Math.max(1, Number(minVideo) || 1);
    if (aboveAll === true || aboveAll === 'true') {
      for (var t = 0; t < target.videoTracks.numTracks; t++) {
        if (!srtx_trackIsFree(target.videoTracks[t], at, end)) first = Math.max(first, t + 1);
      }
    }
    var vb = srtx_freeBase(target.videoTracks, first, nv, at, end);
    var ab = srtx_freeBase(target.audioTracks, 1, na, at, end);
    if (vb < 0 || ab < 0) return srtx_fail('Não há trilhas livres na agulha para este modelo');

    var before = {};
    var seqs = app.project.sequences;
    for (var i = 0; i < seqs.numSequences; i++) before[String(seqs[i].sequenceID)] = true;
    app.project.importSequences(prprojPath, [String(sequenceId)]);
    var tpl = null;
    seqs = app.project.sequences;
    for (var j = 0; j < seqs.numSequences; j++) if (!before[String(seqs[j].sequenceID)]) tpl = seqs[j];
    if (!tpl) return srtx_fail('O Premiere não conseguiu abrir o modelo');
    try { tpl.projectItem.moveBin(srtx_findBin('SRTX Modelos')); } catch (ignored) {}

    srtx_ensureTracks(target, nv ? vb + nv : 0, na ? ab + na : 0);
    app.project.openSequence(tpl.sequenceID);
    srtx_ensureTracks(tpl, nv ? vb + nv : 0, na ? ab + na : 0);
    srtx_shiftTracks(nv ? vb : 0, na ? ab : 0);
    var count = 0;
    srtx_eachClip(tpl, function (clip) { clip.setSelected(true, true); count++; });
    return srtx_json({ ok: true, template: String(tpl.sequenceID), target: String(target.sequenceID), at: at, playhead: playhead, clamped: clamped, videoBase: vb, audioBase: ab, clips: count });
  } catch (error) {
    return srtx_fail(error);
  }
}

// Volta para a cópia do modelo e seleciona tudo de novo (segunda tentativa de copiar).
function srtx_reselectTemplate(templateId) {
  try {
    var tpl = srtx_findSequence(templateId);
    if (!tpl) return srtx_fail('A cópia do modelo sumiu');
    app.project.openSequence(tpl.sequenceID);
    srtx_eachClip(tpl, function (clip) { clip.setSelected(true, true); });
    return srtx_json({ ok: true });
  } catch (error) {
    return srtx_fail(error);
  }
}

function srtx_countPasted(targetId, at, videoBase, audioBase, duration) {
  try {
    var target = srtx_findSequence(targetId);
    if (!target) return srtx_fail('A sequência de trabalho sumiu');
    var from = Number(at) - 0.02;
    var until = Number(at) + Math.max(0.1, Number(duration) || 0.1);
    var pasted = 0;
    srtx_eachClip(target, function (clip, kind, track) {
      var base = kind === 'v' ? Number(videoBase) : Number(audioBase);
      var start = srtx_seconds(clip.start);
      if (track >= base && start >= from && start < until) pasted++;
    });
    return srtx_json({ ok: true, pasted: pasted });
  } catch (error) {
    return srtx_fail(error);
  }
}

function srtx_openForPaste(targetId, at) {
  try {
    var target = srtx_findSequence(targetId);
    if (!target) return srtx_fail('A sequência de trabalho sumiu');
    app.project.openSequence(target.sequenceID);
    var seq = app.project.activeSequence;
    srtx_eachClip(seq, function (clip) { if (clip.isSelected()) clip.setSelected(false, true); });
    seq.setPlayerPosition(String(Math.round(Number(at) * SRTX_TICKS_PER_SECOND)));
    return srtx_json({ ok: true, name: String(seq.name) });
  } catch (error) {
    return srtx_fail(error);
  }
}

// Apaga a cópia do modelo e conta quantos clipes chegaram na agulha.
function srtx_finishTemplate(templateId, targetId, at, videoBase, audioBase, duration) {
  try {
    var tpl = srtx_findSequence(templateId);
    if (tpl) app.project.deleteSequence(tpl);
    var root = app.project.rootItem;
    for (var k = root.children.numItems - 1; k >= 0; k--) {
      var bin = root.children[k];
      if (bin && bin.type === ProjectItemType.BIN && bin.name === 'SRTX Modelos' && bin.children.numItems === 0) bin.deleteBin();
    }
    var target = srtx_findSequence(targetId);
    if (!target) return srtx_fail('A sequência de trabalho sumiu');
    app.project.openSequence(target.sequenceID);
    var from = Number(at) - 0.02;
    var pasted = 0;
    srtx_eachClip(target, function (clip, kind, track) {
      var base = kind === 'v' ? Number(videoBase) : Number(audioBase);
      var start = srtx_seconds(clip.start);
      if (track >= base && start >= from && start < Number(at) + Math.max(0.1, Number(duration) || 0.1)) pasted++;
    });
    return srtx_json({ ok: true, pasted: pasted });
  } catch (error) {
    return srtx_fail(error);
  }
}

// ---------- Biblioteca: inserir como overlay (D-034) ----------
// Modo de mesclagem = propriedade 1 do componente Opacidade. Os números seguem a ordem
// alfabética dos nomes em inglês (conferido na interface do Premiere 2027):
// 14 = Subexposição linear (Adição), 18 = Normal, 22 = Tela.
var SRTX_BLEND = { normal: 18, tela: 22, adicao: 14 };

function srtx_opacityComponent(clip) {
  for (var c = 0; c < clip.components.numItems; c++) {
    if (String(clip.components[c].matchName) === 'AE.ADBE Opacity') return clip.components[c];
  }
  return null;
}

function srtx_motionComponent(clip) {
  for (var c = 0; c < clip.components.numItems; c++) {
    if (String(clip.components[c].matchName) === 'AE.ADBE Motion') return clip.components[c];
  }
  return null;
}

// Overlay: do tamanho da seleção (ou In/Out; sem nenhum dos dois, na agulha com a
// duração do arquivo), acima de tudo no trecho, com o modo de mesclagem escolhido e
// escalado para cobrir o quadro inteiro (overlay 16:9 em sequência vertical).
// peak (Transições, D-035): segundos do começo do arquivo até o pico. Com ele, o arquivo
// começa em agulha − pico (o pico cai exatamente na agulha) e ignora a seleção.
function srtx_insertOverlay(path, blend, duration, hasAudio, srcWidth, srcHeight, peak) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return srtx_fail('Nenhuma sequência aberta');
    var file = new File(path);
    if (!file.exists) return srtx_fail('Arquivo não encontrado: ' + path);
    var centered = peak !== undefined && peak !== null && String(peak) !== '' && !isNaN(Number(peak));
    var clamped = false;
    var range = centered ? null : srtx_layerRange(seq);
    var fromSelection = !!range;
    if (!range) {
      var at = srtx_seconds(seq.getPlayerPosition());
      if (centered) {
        at -= Number(peak);
        if (at < 0) { at = 0; clamped = true; }
      }
      var len = Math.max(0.1, Number(duration) || 5);
      range = { from: at, to: at + len, above: 0 };
      for (var t = 0; t < seq.videoTracks.numTracks; t++) if (!srtx_trackIsFree(seq.videoTracks[t], range.from, range.to)) range.above = t + 1;
    }
    var withAudio = hasAudio === true || hasAudio === 'true';
    var base = -1;
    for (var b = Math.max(1, range.above); b < 99; b++) {
      var video = seq.videoTracks[b];
      if (video && (video.isLocked() || !srtx_trackIsFree(video, range.from, range.to))) continue;
      if (withAudio) {
        var audio = seq.audioTracks[b];
        if (audio && (audio.isLocked() || !srtx_trackIsFree(audio, range.from, range.to))) continue;
      }
      base = b;
      break;
    }
    if (base < 0) return srtx_fail('Não há trilha livre acima do trecho');
    srtx_ensureTracks(seq, base + 1, withAudio ? base + 1 : 0);

    var bin = srtx_findBin('SRTX Biblioteca');
    var item = srtx_findImported(bin, file.fsName);
    if (!item) {
      app.project.importFiles([file.fsName], true, bin, false);
      item = srtx_findImported(bin, file.fsName);
    }
    if (!item) return srtx_fail('Não foi possível importar o overlay');

    var track = seq.videoTracks[base];
    track.overwriteClip(item, range.from);
    var clip = srtx_clipAt(track, range.from);
    if (!clip) return srtx_fail('O overlay não apareceu na timeline');
    if (fromSelection) {
      var end = new Time();
      end.seconds = range.to;
      clip.end = end;
    }
    var mode = SRTX_BLEND[String(blend)];
    var opacity = srtx_opacityComponent(clip);
    if (mode !== undefined && opacity && opacity.properties.numItems > 1) opacity.properties[1].setValue(mode, true);

    // Cobre o quadro: escala = maior razão entre o quadro da sequência e o do arquivo.
    var scaled = 0;
    var sw = Number(srcWidth) || 0;
    var sh = Number(srcHeight) || 0;
    var fw = Number(seq.frameSizeHorizontal) || 0;
    var fh = Number(seq.frameSizeVertical) || 0;
    if (sw && sh && fw && fh && (sw !== fw || sh !== fh)) {
      var motion = srtx_motionComponent(clip);
      scaled = Math.ceil(Math.max(fw / sw, fh / sh) * 1000) / 10;
      if (motion && motion.properties.numItems > 1) motion.properties[1].setValue(scaled, true);
    }
    var tooShort = fromSelection && srtx_seconds(clip.end) < range.to - 0.05;
    srtx_eachClip(seq, function (c2) { if (c2.isSelected()) c2.setSelected(false, true); });
    clip.setSelected(true, true);
    return srtx_json({ ok: true, track: base + 1, from: range.from, to: srtx_seconds(clip.end), fromSelection: fromSelection, scale: scaled, tooShort: tooShort, clamped: clamped });
  } catch (error) {
    return srtx_fail(error);
  }
}

// ---------- Aba Camadas (D-030) ----------

// Trecho para aplicar a camada: os clipes selecionados ou, sem seleção, o In/Out.
// "above" é a primeira trilha de vídeo acima de tudo o que existe nesse trecho,
// para a camada de ajuste afetar todos os clipes abaixo dela.
function srtx_layerRange(seq) {
  var from = Infinity;
  var to = -Infinity;
  var count = 0;
  srtx_eachClip(seq, function (clip) {
    if (!clip.isSelected()) return;
    count++;
    from = Math.min(from, srtx_seconds(clip.start));
    to = Math.max(to, srtx_seconds(clip.end));
  });
  if (!count) {
    var inPoint = srtx_seconds(seq.getInPointAsTime());
    var outPoint = srtx_seconds(seq.getOutPointAsTime());
    if (!(inPoint >= 0 && outPoint > inPoint)) return null;
    from = inPoint;
    to = outPoint;
  }
  var above = 0;
  for (var t = 0; t < seq.videoTracks.numTracks; t++) {
    if (!srtx_trackIsFree(seq.videoTracks[t], from, to)) above = t + 1;
  }
  return { from: from, to: to, above: above, selected: count };
}

function srtx_binItem(bin, name) {
  for (var i = 0; i < bin.children.numItems; i++) {
    if (bin.children[i].name === name) return bin.children[i];
  }
  return null;
}

function srtx_allNodeIds() {
  var ids = {};
  var walk = function (item) {
    for (var i = 0; i < item.children.numItems; i++) {
      var child = item.children[i];
      ids[String(child.nodeId)] = true;
      if (child.type === ProjectItemType.BIN) walk(child);
    }
  };
  walk(app.project.rootItem);
  return ids;
}

// A camada de ajuste vem do modelo que acompanha o painel (o Premiere não deixa
// script criar uma do zero). Importada uma vez, fica em "SRTX Camadas".
function srtx_adjustmentItem(templatePath, sequenceId) {
  var NAME = 'Camada de ajuste SRTX';
  var bin = srtx_findBin('SRTX Camadas');
  var found = srtx_binItem(bin, NAME);
  if (found) return found;
  if (!new File(templatePath).exists) throw new Error('Modelo da camada de ajuste não encontrado no painel');
  var known = srtx_allNodeIds();
  var before = {};
  var seqs = app.project.sequences;
  for (var i = 0; i < seqs.numSequences; i++) before[String(seqs[i].sequenceID)] = true;
  app.project.importSequences(templatePath, [String(sequenceId)]);
  var tpl = null;
  seqs = app.project.sequences;
  for (var j = 0; j < seqs.numSequences; j++) if (!before[String(seqs[j].sequenceID)]) tpl = seqs[j];
  if (!tpl) throw new Error('O Premiere não conseguiu abrir o modelo da camada de ajuste');
  var item = null;
  srtx_eachClip(tpl, function (clip, kind) { if (kind === 'v' && !item) item = clip.projectItem; });
  app.project.deleteSequence(tpl);
  if (!item) throw new Error('O modelo da camada de ajuste veio vazio');
  // Só move e renomeia se o item é novo (não mexe numa camada que já era do projeto).
  if (!known[String(item.nodeId)]) {
    try { item.moveBin(bin); } catch (ignored) {}
    try { item.name = NAME; } catch (ignored2) {}
  } else if (!bin.children.numItems) {
    try { bin.deleteBin(); } catch (ignored3) {}
  }
  return item;
}

function srtx_videoEffect(names) {
  app.enableQE();
  for (var i = 0; i < names.length; i++) {
    var effect = null;
    try { effect = qe.project.getVideoEffectByName(names[i]); } catch (ignored) {}
    if (effect && effect.name) return effect;
  }
  return null;
}

function srtx_qeItemAt(trackIndex, seconds) {
  app.enableQE();
  var track = qe.project.getActiveSequence().getVideoTrackAt(trackIndex);
  var best = null;
  for (var i = 0; i < track.numItems; i++) {
    var item = track.getItemAt(i);
    if (!item || item.type === 'Empty') continue;
    var start = Number(item.start.ticks) / SRTX_TICKS_PER_SECOND;
    if (Math.abs(start - seconds) < 0.05) best = item;
  }
  return best;
}

function srtx_clipAt(track, seconds) {
  for (var i = 0; i < track.clips.numItems; i++) {
    if (Math.abs(srtx_seconds(track.clips[i].start) - seconds) < 0.05) return track.clips[i];
  }
  return null;
}

// effect: '' (camada vazia) ou 'transform'.
function srtx_addAdjustment(templatePath, sequenceId, effect) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return srtx_fail('Nenhuma sequência aberta');
    var range = srtx_layerRange(seq);
    if (!range) return srtx_fail('Selecione os clipes na timeline (ou marque In e Out) para dar o tamanho da camada.');
    var item = srtx_adjustmentItem(templatePath, sequenceId);
    app.project.openSequence(seq.sequenceID);
    var base = srtx_freeBase(seq.videoTracks, range.above, 1, range.from, range.to);
    if (base < 0) return srtx_fail('Não há trilha livre acima da seleção');
    srtx_ensureTracks(seq, base + 1, 0);
    var track = seq.videoTracks[base];
    if (track.isLocked()) return srtx_fail('A trilha V' + (base + 1) + ' está travada');
    track.overwriteClip(item, range.from);
    var clip = srtx_clipAt(track, range.from);
    if (!clip) return srtx_fail('A camada não apareceu na timeline');
    var end = new Time();
    end.seconds = range.to;
    clip.end = end;
    var applied = '';
    if (effect === 'transform') {
      var fx = srtx_videoEffect(['Transformar', 'Transform']);
      var qeItem = srtx_qeItemAt(base, range.from);
      if (!fx || !qeItem) return srtx_json({ ok: true, track: base + 1, from: range.from, to: range.to, warning: 'Camada criada, mas não achei o efeito Transformar.' });
      qeItem.addVideoEffect(fx);
      applied = String(fx.name);
    }
    srtx_eachClip(seq, function (c) { if (c.isSelected()) c.setSelected(false, true); });
    clip.setSelected(true, true);
    return srtx_json({ ok: true, track: base + 1, from: range.from, to: range.to, effect: applied });
  } catch (error) {
    return srtx_fail(error);
  }
}

// Camadas salvas pelo usuário (ex.: marca d'água): mesmo caminho dos modelos,
// mas colado no começo da seleção, acima de tudo, e esticado até o fim dela.
function srtx_prepareLayer(prprojPath, sequenceId, videoTracks, audioTracks) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return srtx_fail('Nenhuma sequência aberta');
    var range = srtx_layerRange(seq);
    if (!range) return srtx_fail('Selecione os clipes na timeline (ou marque In e Out) para dar o tamanho da camada.');
    seq.setPlayerPosition(String(Math.round(range.from * SRTX_TICKS_PER_SECOND)));
    var result = srtx_parse(srtx_prepareTemplate(prprojPath, sequenceId, videoTracks, audioTracks, range.to - range.from, Math.max(1, range.above)));
    if (!result.ok) return srtx_json(result);
    result.stretchTo = range.to;
    return srtx_json(result);
  } catch (error) {
    return srtx_fail(error);
  }
}

// Estica os clipes colados até o fim da seleção.
function srtx_stretchPasted(targetId, from, videoBase, to) {
  try {
    var seq = srtx_findSequence(targetId);
    if (!seq) return srtx_fail('A sequência de trabalho sumiu');
    var n = 0;
    for (var t = Number(videoBase); t < seq.videoTracks.numTracks; t++) {
      var clip = srtx_clipAt(seq.videoTracks[t], Number(from));
      if (clip && Math.abs(srtx_seconds(clip.end) - Number(to)) > 0.001) {
        var end = new Time();
        end.seconds = Number(to);
        clip.end = end;
        n++;
      }
    }
    return srtx_json({ ok: true, stretched: n });
  } catch (error) {
    return srtx_fail(error);
  }
}

// ---------- Camada rápida: um arquivo só + posição/escala/opacidade ----------
// Quando a camada salva é um único clipe de arquivo sem keyframes e sem efeitos extras
// (ex.: marca d'água), guarda o caminho e os valores de Movimento/Opacidade. Aplicar
// vira overwriteClip + valores, sem copiar e colar (instantâneo).

function srtx_plainValue(value) {
  if (typeof value === 'number' || typeof value === 'boolean') return true;
  if (value instanceof Array) {
    for (var i = 0; i < value.length; i++) if (typeof value[i] !== 'number') return false;
    return true;
  }
  return false;
}

function srtx_captureClip() {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return srtx_json({ ok: true, fast: null });
    var picked = [];
    srtx_eachClip(seq, function (clip, kind) { if (clip.isSelected()) picked.push({ clip: clip, kind: kind }); });
    if (picked.length !== 1 || picked[0].kind !== 'v') return srtx_json({ ok: true, fast: null });
    var clip = picked[0].clip;
    var media = '';
    try { media = clip.projectItem ? String(clip.projectItem.getMediaPath()) : ''; } catch (ignored) {}
    if (!media || !new File(media).exists) return srtx_json({ ok: true, fast: null });
    // Só Opacidade e Movimento (os intrínsecos); com efeito extra ou keyframe, não serve.
    if (clip.components.numItems > 2) return srtx_json({ ok: true, fast: null });
    var components = [];
    for (var c = 0; c < clip.components.numItems; c++) {
      var comp = clip.components[c];
      var props = [];
      for (var p = 0; p < comp.properties.numItems; p++) {
        var prop = comp.properties[p];
        try { if (prop.isTimeVarying()) return srtx_json({ ok: true, fast: null }); } catch (ignored2) {}
        var value;
        try { value = prop.getValue(); } catch (ignored3) { continue; }
        if (srtx_plainValue(value)) props.push({ i: p, name: String(prop.displayName), v: value });
      }
      components.push({ matchName: String(comp.matchName), props: props });
    }
    return srtx_json({ ok: true, fast: { media: new File(media).fsName, components: components } });
  } catch (error) {
    return srtx_fail(error);
  }
}

function srtx_addFileLayer(mediaPath, componentsJson) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return srtx_fail('Nenhuma sequência aberta');
    var file = new File(mediaPath);
    if (!file.exists) return srtx_fail('Arquivo da camada não encontrado: ' + mediaPath);
    var range = srtx_layerRange(seq);
    if (!range) return srtx_fail('Selecione os clipes na timeline (ou marque In e Out) para dar o tamanho da camada.');
    var bin = srtx_findBin('SRTX Camadas');
    var item = srtx_findImported(bin, file.fsName);
    if (!item) {
      app.project.importFiles([file.fsName], true, bin, false);
      item = srtx_findImported(bin, file.fsName);
    }
    if (!item) return srtx_fail('Não foi possível importar o arquivo da camada');
    var base = srtx_freeBase(seq.videoTracks, range.above, 1, range.from, range.to);
    if (base < 0) return srtx_fail('Não há trilha livre acima da seleção');
    srtx_ensureTracks(seq, base + 1, 0);
    var track = seq.videoTracks[base];
    if (track.isLocked()) return srtx_fail('A trilha V' + (base + 1) + ' está travada');
    track.overwriteClip(item, range.from);
    var clip = srtx_clipAt(track, range.from);
    if (!clip) return srtx_fail('A camada não apareceu na timeline');
    var end = new Time();
    end.seconds = range.to;
    clip.end = end;
    var saved = srtx_parse(componentsJson);
    for (var c = 0; c < saved.length; c++) {
      var comp = null;
      for (var k = 0; k < clip.components.numItems; k++) if (String(clip.components[k].matchName) === saved[c].matchName) comp = clip.components[k];
      if (!comp) continue;
      for (var p = 0; p < saved[c].props.length; p++) {
        var entry = saved[c].props[p];
        var prop = comp.properties[entry.i];
        if (!prop || String(prop.displayName) !== entry.name) continue;
        try { prop.setValue(entry.v, true); } catch (ignored) {}
      }
    }
    srtx_eachClip(seq, function (c2) { if (c2.isSelected()) c2.setSelected(false, true); });
    clip.setSelected(true, true);
    return srtx_json({ ok: true, track: base + 1, from: range.from, to: range.to });
  } catch (error) {
    return srtx_fail(error);
  }
}

// ---------- Som: salvar trechos/conjuntos da timeline (D-031) ----------
// Devolve os clipes de áudio selecionados (arquivo, trecho usado da fonte, posição
// na timeline e volume em dB) para o painel gerar um arquivo novo com o ffmpeg.
function srtx_captureAudio() {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return srtx_fail('Nenhuma sequência aberta');
    var clips = [];
    var problems = [];
    srtx_eachClip(seq, function (clip, kind) {
      if (kind !== 'a' || !clip.isSelected()) return;
      var media = '';
      try { media = clip.projectItem ? String(clip.projectItem.getMediaPath()) : ''; } catch (ignored) {}
      if (!media || !new File(media).exists) { problems.push(String(clip.name) + ' (sem arquivo)'); return; }
      var speed = 1;
      try { speed = Number(clip.getSpeed()) || 1; } catch (ignored2) {}
      if (Math.abs(speed - 1) > 0.001 || (clip.isSpeedReversed && clip.isSpeedReversed())) { problems.push(String(clip.name) + ' (velocidade alterada)'); return; }
      // Nível do Volume: 0,1778 = 0 dB (dB = 20·log10(v) + 15).
      var db = 0;
      for (var c = 0; c < clip.components.numItems; c++) {
        var comp = clip.components[c];
        if (String(comp.matchName).indexOf('Internal Volume') !== 0) continue;
        for (var p = 0; p < comp.properties.numItems; p++) {
          var v = null;
          try { v = comp.properties[p].getValue(); } catch (ignored3) {}
          if (typeof v === 'number' && v > 0) { db = 20 * Math.log(v) / Math.LN10 + 15; break; }
        }
      }
      clips.push({
        media: new File(media).fsName,
        name: String(clip.name),
        start: srtx_seconds(clip.start),
        sourceIn: srtx_seconds(clip.inPoint),
        duration: srtx_seconds(clip.end) - srtx_seconds(clip.start),
        db: Math.round(db * 100) / 100
      });
    });
    if (!clips.length) {
      return srtx_fail(problems.length
        ? 'Não dá para salvar: ' + problems.join(', ') + '.'
        : 'Selecione na timeline os sons que quer guardar (um trecho cortado ou vários juntos).');
    }
    return srtx_json({ ok: true, clips: clips, skipped: problems });
  } catch (error) {
    return srtx_fail(error);
  }
}

// Abre o projeto criado pelo botão "Novo vídeo" (D-032).
function srtx_openProject(prprojPath) {
  try {
    var file = new File(prprojPath);
    if (!file.exists) return srtx_fail('Projeto não encontrado: ' + prprojPath);
    var opened = app.openDocument(file.fsName, true, false, true);
    return srtx_json({ ok: true, opened: opened !== false });
  } catch (error) {
    return srtx_fail(error);
  }
}

// Print do quadro na agulha: PNG na pasta do projeto ("SRTX Prints") e importado no projeto.
function srtx_screenshot() {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return srtx_fail('Nenhuma sequência aberta');
    var folder = srtx_projectFolder();
    if (!folder) return srtx_fail('Salve o projeto antes de tirar o print');
    var dir = new Folder(folder + '/SRTX Prints');
    if (!dir.exists) dir.create();
    var at = srtx_seconds(seq.getPlayerPosition());
    var stamp = Math.floor(at / 60) + 'm' + ('0' + Math.floor(at % 60)).slice(-2) + 's' + ('0' + Math.floor((at % 1) * 100)).slice(-2);
    var name = String(seq.name).replace(/[\\\/:*?"<>|]/g, '') + ' ' + stamp;
    var base = dir.fsName + '/' + name;
    for (var n = 2; new File(base + '.png').exists; n++) base = dir.fsName + '/' + name + ' (' + n + ')';
    app.enableQE();
    qe.project.getActiveSequence().exportFramePNG(String(Math.round(at * SRTX_TICKS_PER_SECOND)), base);
    var file = new File(base + '.png');
    for (var w = 0; w < 30 && !file.exists; w++) $.sleep(100);
    if (!file.exists && new File(base + '.png.png').exists) { new File(base + '.png.png').rename(file.name); file = new File(base + '.png'); }
    if (!file.exists) return srtx_fail('O Premiere não gerou o print');
    app.project.importFiles([file.fsName], true, srtx_findBin('SRTX Prints'), false);
    return srtx_json({ ok: true, path: file.fsName });
  } catch (error) {
    return srtx_fail(error);
  }
}

// Fecha as abas das outras sequências na timeline (não apaga nada).
function srtx_closeOtherSequences() {
  try {
    var active = app.project.activeSequence;
    if (!active) return srtx_fail('Nenhuma sequência aberta');
    app.enableQE();
    var closed = 0;
    var seqs = app.project.sequences;
    for (var i = 0; i < seqs.numSequences; i++) {
      var s = seqs[i];
      if (String(s.sequenceID) === String(active.sequenceID)) continue;
      try { if (s.close && s.close()) closed++; } catch (ignored) {}
    }
    app.project.openSequence(active.sequenceID);
    return srtx_json({ ok: true, closed: closed });
  } catch (error) {
    return srtx_fail(error);
  }
}

function srtx_setPlayhead(seconds) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return srtx_fail('Nenhuma sequência aberta');
    var ticks = Math.round(Number(seconds) * SRTX_TICKS_PER_SECOND);
    seq.setPlayerPosition(String(ticks));
    return srtx_json({ ok: true });
  } catch (error) {
    return srtx_fail(error);
  }
}


// ---------- Transições: importar do projeto aberto (D-035) ----------

// Caminho de pastas do projeto até cada item ("Transições/Zoom/16x9").
function srtx_binPaths() {
  var paths = {};
  var walk = function (item, prefix) {
    for (var i = 0; i < item.children.numItems; i++) {
      var child = item.children[i];
      paths[String(child.nodeId)] = prefix;
      if (child.type === ProjectItemType.BIN) walk(child, prefix ? prefix + '/' + child.name : String(child.name));
    }
  };
  walk(app.project.rootItem, '');
  return paths;
}

// Todas as sequências do projeto, com tamanho de quadro e pasta; o painel filtra 16:9 e 9:16.
function srtx_listProjectSequences() {
  try {
    if (!app.project) return srtx_fail('Nenhum projeto aberto');
    var active = app.project.activeSequence;
    var paths = srtx_binPaths();
    var list = [];
    var seqs = app.project.sequences;
    for (var i = 0; i < seqs.numSequences; i++) {
      var s = seqs[i];
      var bin = '';
      try { bin = paths[String(s.projectItem.nodeId)] || ''; } catch (ignored) {}
      var clips = 0;
      srtx_eachClip(s, function () { clips++; });
      list.push({
        id: String(s.sequenceID),
        name: String(s.name),
        bin: bin,
        width: Number(s.frameSizeHorizontal) || 0,
        height: Number(s.frameSizeVertical) || 0,
        duration: srtx_seconds(s.end),
        clips: clips,
        active: !!active && String(active.sequenceID) === String(s.sequenceID)
      });
    }
    var projectName = String(app.project.name || '').replace(/\.prproj$/i, '');
    return srtx_json({ ok: true, project: projectName, path: String(app.project.path || ''), activeId: active ? String(active.sequenceID) : '', sequences: list });
  } catch (error) {
    return srtx_fail(error);
  }
}

function srtx_mediaPath(clip) {
  try { return clip.projectItem ? String(clip.projectItem.getMediaPath() || '') : ''; } catch (error) { return ''; }
}

function srtx_nodeId(clip) {
  try { return clip.projectItem ? String(clip.projectItem.nodeId) : ''; } catch (error) { return ''; }
}

// Exporta uma sequência de transição como modelo (.prproj + quadros).
// keepFootage = false: se há camadas de ajuste (itens sem arquivo), as imagens de
// exemplo abaixo da camada mais baixa saem do modelo (e o áudio ligado a elas).
// Pico: 1º marcador da sequência; senão o corte entre as imagens de exemplo; senão o meio.
function srtx_exportTransition(sequenceId, prprojPath, thumbBase, frames, keepFootage) {
  var src = srtx_findSequence(sequenceId);
  if (!src) return srtx_fail('Sequência não encontrada');
  try {
    app.project.openSequence(src.sequenceID);
    var seq = app.project.activeSequence;
    var lowestSynthetic = 999;
    srtx_eachClip(seq, function (clip, kind, track) {
      if (kind === 'v' && !srtx_mediaPath(clip)) lowestSynthetic = Math.min(lowestSynthetic, track);
    });
    var keep = !(keepFootage === false || keepFootage === 'false') || lowestSynthetic === 999;
    var dropped = {};
    var cuts = [];
    srtx_eachClip(seq, function (clip, kind, track) {
      if (kind === 'v' && !keep && track < lowestSynthetic && srtx_mediaPath(clip)) {
        dropped[srtx_nodeId(clip)] = true;
        cuts.push(srtx_seconds(clip.start), srtx_seconds(clip.end));
      }
    });
    var from = Infinity;
    var to = -Infinity;
    var kept = 0;
    srtx_eachClip(seq, function (clip, kind, track) {
      var drop = kind === 'v' ? !keep && track < lowestSynthetic && !!srtx_mediaPath(clip) : !keep && !!dropped[srtx_nodeId(clip)];
      clip.setSelected(!drop, true);
      if (!drop) {
        kept++;
        from = Math.min(from, srtx_seconds(clip.start));
        to = Math.max(to, srtx_seconds(clip.end));
      }
    });
    if (!kept) return srtx_fail('A sequência “' + src.name + '” está vazia');

    var peak = null;
    try {
      if (seq.markers && seq.markers.numMarkers > 0) {
        var m = srtx_seconds(seq.markers.getFirstMarker().start);
        if (m >= from && m <= to) peak = m;
      }
    } catch (ignoredMarker) {}
    if (peak === null && cuts.length) {
      var center = (from + to) / 2;
      for (var c = 0; c < cuts.length; c++) {
        var t = cuts[c];
        if (t > from + 0.01 && t < to - 0.01 && (peak === null || Math.abs(t - center) < Math.abs(peak - center))) peak = t;
      }
    }
    if (peak === null) peak = (from + to) / 2;

    // Miniatura da sequência original (com as imagens de exemplo, mostra o efeito).
    var thumbs = 0;
    if (thumbBase) {
      try { thumbs = srtx_exportFrames(thumbBase, from, to, frames); } catch (ignoredThumb) {}
    }
    // O pico também vira a agulha: srtx_saveSelection devolve o pico relativo.
    seq.setPlayerPosition(String(Math.round(peak * SRTX_TICKS_PER_SECOND)));
    var info = srtx_parse(srtx_saveSelection(prprojPath, '', 1));
    if (!info.ok) return srtx_json(info);
    info.peak = peak - info.from;
    info.thumbs = thumbs;
    info.kept = kept;
    info.droppedFootage = !keep;
    info.name = String(src.name);
    srtx_eachClip(seq, function (clip) { if (clip.isSelected()) clip.setSelected(false, true); });
    return srtx_json(info);
  } catch (error) {
    return srtx_fail(error);
  }
}

function srtx_openSequenceById(sequenceId) {
  try {
    var seq = srtx_findSequence(sequenceId);
    if (!seq) return srtx_fail('Sequência não encontrada');
    app.project.openSequence(seq.sequenceID);
    return srtx_json({ ok: true });
  } catch (error) {
    return srtx_fail(error);
  }
}

// Formato da sequência ativa, para a aba Transições mostrar só o que serve.
function srtx_activeFrame() {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return srtx_json({ ok: true, width: 0, height: 0 });
    return srtx_json({ ok: true, width: Number(seq.frameSizeHorizontal) || 0, height: Number(seq.frameSizeVertical) || 0, id: String(seq.sequenceID) });
  } catch (error) {
    return srtx_fail(error);
  }
}
