import {AudioMonitor} from "./audio-monitor.js";
import {tokens, cost, distribution, network} from "./metrics.js";

const {RealtimeClient} = await import("./realtime-client.js" + new URL(import.meta.url).search);
const el = id => document.getElementById(id);
const firstTurnHint = "请先用英语说一句，例如：Hello!";
const labels = {IDLE: "未连接", CONNECTING: "正在连接", INITIALIZING: "模型初始化", LISTENING: "等待你说话",
  USER_SPEAKING: "你正在说话", THINKING: "老师正在准备回复", AI_SPEAKING: "老师正在说话",
  DISCONNECTING: "正在结束", ERROR: "会话异常"};
const fmt = value => value == null ? "N/A" : Number(value.toFixed(2)).toString();
let config, active, last;
const bubbles = new Map();

function render(state) {
  el("state").textContent = labels[state] + (active?.user && active?.playing ? " · 双方同时说话" : "");
  el("state").dataset.state = state;
  el("start").disabled = !config?.configured || !!active;
  el("end").disabled = !active;
  el("mute").disabled = !active?.ready;
  el("interrupt").disabled = !active?.response || !!active.cancel;
  el("settings").disabled = !!active;
  el("mute").textContent = active?.muted ? "恢复麦克风" : "静音";
}

function conversationState(run) {
  if (active !== run || !run.ready) return;
  render(run.user ? "USER_SPEAKING" : run.playing ? "AI_SPEAKING" :
    (run.response || run.turn?.waiting) ? "THINKING" : "LISTENING");
}

function clearChat() {
  bubbles.clear();
  el("chat").replaceChildren();
  el("empty").hidden = false;
}

function subtitle(event, user, value, append = false) {
  const key = (user ? "u:" : "a:") + (event.item_id || event.response_id) + ":" + (event.content_index ?? 0);
  if (!bubbles.has(key)) {
    const box = document.createElement("div");
    box.className = "bubble" + (user ? " user" : "");
    const label = document.createElement("strong");
    label.textContent = user ? "You" : "Teacher";
    const text = document.createElement("span");
    box.append(label, text);
    el("chat").append(box);
    bubbles.set(key, {box, text, final: false, response: event.response_id});
  }
  const entry = bubbles.get(key);
  if (append && entry.final) return;
  entry.text.textContent = append ? entry.text.textContent + value : value;
  entry.final = !append;
  el("empty").hidden = true;
  el("chat").scrollTop = el("chat").scrollHeight;
}

function mark(run, type, data = {}) {
  const t = performance.now() - run.start;
  if (run.log.length < 15000) run.log.push({t, type, ...data});
  run.times[type] ??= t;
  return t;
}

function summary(run) {
  const values = tokens([...run.usage.values()]);
  const times = run.times;
  const difference = (end, start) => times[end] != null && times[start] != null ? times[end] - times[start] : null;
  return {
    duration: (run.duration ?? performance.now() - run.start) / 1000,
    turns: run.turns.length, failures: run.failures, disconnects: run.disconnects,
    rtcMs: difference("rtc.connected", "connection.start"),
    dataChannelMs: difference("channel.open", "connection.start"),
    initMs: difference("session.updated", "session.update"),
    fromVadToResponse: distribution(run.turns.map(turn => turn.responseMs).filter(Number.isFinite)),
    fromVadToPlayback: distribution(run.turns.map(turn => turn.playMs).filter(Number.isFinite)),
    estimatedVadWait: distribution(run.turns.map(turn => turn.vadMs).filter(Number.isFinite)),
    estimatedSpeechToPlayback: distribution(run.turns.map(turn => turn.totalMs).filter(Number.isFinite)),
    interruption: distribution(run.interrupts.filter(item => item.cancelled).map(item => item.ms).filter(Number.isFinite)),
    interruptionConfirmed: run.interrupts.filter(item => item.cancelled && Number.isFinite(item.ms)).length,
    interruptionObserved: run.interrupts.length,
    tokens: values, responsesWithUsage: [...run.usage.values()].filter(Boolean).length,
    cost: cost(values, config.pricing), currency: config.pricing?.currency ?? null,
    network: run.network
  };
}

function showStats(run) {
  const s = summary(run);
  const dist = d => d.n ? `平均 ${fmt(d.mean)} / P50 ${fmt(d.p50)} / P95 ${fmt(d.p95)} / 最大 ${fmt(d.max)} ms，n=${d.n}${d.n < 10 ? "（少量样本）" : ""}` : "N/A（无样本）";
  el("stats").textContent = [
    `时长 ${fmt(s.duration)} 秒 · ${s.turns} 轮 · ${s.failures} 次错误 · ${s.disconnects} 次断线`,
    `WebRTC / 事件通道 / 模型初始化（ms）\n${fmt(s.rtcMs)} / ${fmt(s.dataChannelMs)} / ${fmt(s.initMs)}`,
    `VAD 判停 → 模型响应\n${dist(s.fromVadToResponse)}`,
    `VAD 判停 → 播放（估算）\n${dist(s.fromVadToPlayback)}`,
    `末次语音 → VAD 判停（估算）\n${dist(s.estimatedVadWait)}`,
    `末次语音 → 播放（估算）\n${dist(s.estimatedSpeechToPlayback)}`,
    `打断 ${s.interruptionConfirmed}/${s.interruptionObserved} 次已观测确认（估算）\n${dist(s.interruption)}`,
    `Token（音频入 / 出 · 文本入 / 出 · 缓存 · 总计）\n${fmt(s.tokens.inputAudio)} / ${fmt(s.tokens.outputAudio)} · ${fmt(s.tokens.inputText)} / ${fmt(s.tokens.outputText)} · ${fmt(s.tokens.cached)} · ${fmt(s.tokens.total)}`,
    `预估费用 ${s.cost == null ? "N/A" : s.cost.toFixed(6) + " " + s.currency}`,
    `ICE ${s.network?.ice ?? "N/A"} · RTT ${fmt(s.network?.rttMs)} ms · Jitter ${fmt(s.network?.jitterMs)} ms`,
    `丢包 ${fmt(s.network?.packetsLost)} · 收 / 发 ${fmt(s.network?.bytesReceived)} / ${fmt(s.network?.bytesSent)} B`
  ].join("\n\n");
}

function stop(run, message = "", error = false) {
  if (active !== run) return;
  render("DISCONNECTING");
  mark(run, "session.end");
  run.duration = performance.now() - run.start;
  active = null;
  clearInterval(run.meterTimer);
  clearInterval(run.statsTimer);
  run.client.close();
  run.monitor.close();
  el("audio").hidden = true;
  for (const name of ["local", "remote"]) el(name).value = 0;
  el("notice").textContent = message;
  last = run;
  showStats(run);
  render(error ? "ERROR" : "IDLE");
}

function fail(run, message, disconnected = false) {
  if (active !== run) return;
  run.failures++;
  if (disconnected) run.disconnects++;
  mark(run, disconnected ? "network.disconnected" : "session.error");
  stop(run, message, true);
}

function beginInterrupt(run, time, method) {
  const id = run.response ?? run.audioResponse;
  if (!id || run.interrupts.some(item => item.id === id)) return;
  run.interrupts.push({id, time, method, cancelled: false, ms: null});
}

function modelEvent(run, event) {
  if (active !== run || (event.event_id && run.seen.has(event.event_id))) return;
  if (event.event_id) run.seen.add(event.event_id);
  const t = mark(run, event.type);
  switch (event.type) {
    case "error":
      if (run.cancel && event.error?.event_id === run.cancel) {
        run.cancel = null;
        run.failures++;
        el("notice").textContent = "模型未接受本次打断请求";
        break;
      }
      {
        const candidate = event.error?.code;
        const code = typeof candidate === "string" && /^[a-zA-Z0-9_.-]{1,64}$/.test(candidate)
          && !candidate.startsWith("sk-") ? candidate : null;
        if (code) mark(run, "model.error.code", {code});
        fail(run, "模型返回错误" + (code ? "（" + code + "）" : "") + "，请查看会话配置或百炼控制台");
      }
      return;
    case "input_audio_buffer.speech_started":
      if (el("notice").textContent === firstTurnHint) el("notice").textContent = "";
      run.user = true;
      beginInterrupt(run, t, "voice");
      if (event.item_id) subtitle(event, true, "转录中…");
      break;
    case "input_audio_buffer.speech_stopped": {
      run.user = false;
      const end = run.lastLocal > t - 6500 ? run.lastLocal : null;
      run.turn = {stopped: t, end, vadMs: end == null ? null : t - end, waiting: true};
      run.turns.push(run.turn);
      break;
    }
    case "conversation.item.input_audio_transcription.completed":
      subtitle(event, true, event.transcript || "未识别到内容");
      break;
    case "conversation.item.input_audio_transcription.failed":
      subtitle(event, true, "语音转录失败或不可用");
      break;
    case "response.created":
      run.response = event.response?.id;
      if (run.turn?.waiting) {
        run.turn.responseMs = t - run.turn.stopped;
        run.turn.waiting = false;
        run.turn.response = run.response;
      }
      break;
    case "response.audio_transcript.delta":
    case "response.text.delta":
      subtitle(event, false, event.delta ?? "", true);
      break;
    case "response.audio_transcript.done":
    case "response.text.done":
      subtitle(event, false, event.transcript ?? event.text ?? "");
      break;
    case "response.done": {
      const response = event.response;
      if (!response?.id || run.usage.has(response.id)) break;
      run.usage.set(response.id, response.usage ?? null);
      mark(run, "response.usage", {status: response.status, tokens: tokens([response.usage])});
      for (const item of response.output ?? []) {
        (item.content ?? []).forEach((part, index) => {
          const value = part.transcript ?? part.text;
          if (value) subtitle({item_id: item.id, response_id: response.id, content_index: index}, false, value);
        });
      }
      const interrupted = run.interrupts.find(item => item.id === response.id);
      if (interrupted) interrupted.cancelled = response.status === "cancelled" || response.status === "incomplete";
      if (response.status !== "completed") {
        for (const entry of bubbles.values()) {
          if (entry.response === response.id) entry.box.firstChild.textContent = "Teacher · " +
            (["cancelled", "incomplete"].includes(response.status) ? "回复中断" : "回复异常");
        }
      }
      if (run.response === response.id) {
        run.response = null;
        run.cancel = null;
      }
      run.lastResponse = response.id;
      break;
    }
  }
  conversationState(run);
}

function meters(run) {
  const t = performance.now() - run.start;
  const local = run.monitor.level("local");
  const remote = run.monitor.level("remote");
  el("local").value = run.muted ? 0 : local ?? 0;
  el("remote").value = remote ?? 0;
  if (!run.muted && local > .015) run.lastLocal = t;
  if (!el("audio").paused && remote > .01) {
    run.lastAudio = t;
    if (!run.playing) {
      run.playing = true;
      run.audioResponse = run.response ?? run.lastResponse;
      mark(run, "playback.start.estimated");
      if (run.turn?.response && run.turn.response === run.audioResponse && run.turn.playMs == null) {
        run.turn.playMs = t - run.turn.stopped;
        if (run.turn.end != null) run.turn.totalMs = t - run.turn.end;
      }
      conversationState(run);
    }
  } else if (run.playing && (t - run.lastAudio >= 250 || el("audio").paused)) {
    run.playing = false;
    mark(run, "playback.end.estimated", {lastAudibleMs: run.lastAudio});
    const attempt = run.interrupts.find(item => item.id === run.audioResponse);
    if (attempt) attempt.ms = Math.max(0, run.lastAudio - attempt.time);
    conversationState(run);
  }
}

el("start").onclick = async () => {
  if (active) return;
  if (!el("threshold").reportValidity() || !el("silence").reportValidity()) return;
  clearChat();
  el("notice").textContent = "";
  const run = {start: performance.now(), log: [], times: {}, failures: 0, disconnects: 0, turns: [],
    interrupts: [], usage: new Map(), seen: new Set(), monitor: new AudioMonitor()};
  active = last = run;
  const session = {
    modalities: ["text", "audio"], voice: el("voice").value,
    instructions: el("prompt").value + "\n" + config.scenes[el("scene").value][1],
    input_audio_transcription: {model: "qwen3-asr-flash-realtime"},
    turn_detection: {type: el("vad").value, threshold: Number(el("threshold").value),
      silence_duration_ms: Number(el("silence").value)}
  };
  run.settings = {tutor: el("tutor").value, scene: el("scene").value, voice: session.voice, vad: session.turn_detection};
  run.client = new RealtimeClient(el("audio"), {
    mark(type) {
      mark(run, type);
      if (type === "session.update") render("INITIALIZING");
      if (type === "playback.blocked") el("notice").textContent = "浏览器阻止了自动播放，请点击音频播放器上的播放按钮";
    },
    event: event => modelEvent(run, event),
    media(name, stream) {
      if (name === "remote") el("audio").hidden = false;
      try { run.monitor.attach(name, stream); } catch { mark(run, "audio.meter.unavailable"); }
    },
    ready() {
      run.ready = true;
      if (!el("notice").textContent) el("notice").textContent = firstTurnHint;
      conversationState(run);
    },
    fail: (message, disconnected) => fail(run, message, disconnected),
    expire: () => stop(run, "已达到会话时长限制")
  });
  el("export").disabled = false;
  render("CONNECTING");
  run.meterTimer = setInterval(() => meters(run), 40);
  run.statsTimer = setInterval(async () => {
    try {
      const previous = run.network?.bytesReceived;
      run.network = await network(run.client.pc);
      if (!run.firstRtp && run.network.bytesReceived > (previous ?? 0)) {
        run.firstRtp = true;
        mark(run, "audio.firstInboundRtp.estimated");
      }
    } catch { /* Stats can be unavailable before or after transport setup. */ }
    if (active === run) showStats(run);
  }, 500);
  try {
    await run.client.start(session, el("token").value, config.maxSeconds);
  } catch (error) {
    if (active !== run) return;
    const mediaMessages = {NotAllowedError: "麦克风权限被拒绝", NotFoundError: "找不到麦克风",
      NotReadableError: "无法读取麦克风，请检查设备是否被占用"};
    fail(run, mediaMessages[error.name] ?? (error.name === "Error" ? error.message : "无法建立 WebRTC 连接"));
  }
};

el("end").onclick = () => stop(active);
el("mute").onclick = () => {
  active.muted = !active.muted;
  active.client.mute(active.muted);
  mark(active, active.muted ? "microphone.muted" : "microphone.unmuted");
  conversationState(active);
};
el("interrupt").onclick = () => {
  if (!active?.response || active.cancel) return;
  active.cancel = active.client.send("response.cancel");
  if (active.cancel) beginInterrupt(active, mark(active, "interrupt.request"), "manual");
  conversationState(active);
};
el("clear").onclick = clearChat;
el("export").onclick = () => {
  if (!last) return;
  const report = {version: config.version, model: config.model, exportedAt: new Date().toISOString(), settings: last.settings,
    summary: summary(last), turns: last.turns, interruptions: last.interrupts, events: last.log};
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], {type: "application/json"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = "english-tutor-v" + config.version + "-debug.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
el("audio").onplay = () => {
  if (active) mark(active, "player.play");
  if (el("notice").textContent.startsWith("浏览器阻止")) el("notice").textContent = "";
};
window.addEventListener("pagehide", () => { if (active) stop(active); });
if (matchMedia("(max-width: 740px)").matches) el("debug").open = false;

try {
  const response = await fetch("/api/config");
  if (!response.ok) throw new Error();
  config = await response.json();
  const fill = (id, entries) => entries.forEach(([value, label]) => el(id).add(new Option(label, value)));
  fill("tutor", Object.entries(config.tutors).map(([id, value]) => [id, value[0]]));
  fill("scene", Object.entries(config.scenes).map(([id, value]) => [id, value[0]]));
  fill("voice", config.voices.map(voice => [voice, voice]));
  fill("vad", Object.entries(config.vad.types));
  for (const [id, bounds] of [["threshold", config.vad.threshold], ["silence", config.vad.silenceMs]]) {
    [el(id).min, el(id).max] = bounds;
  }
  el("tutor").onchange = () => { el("prompt").value = config.tutors[el("tutor").value][1]; };
  el("tutor").onchange();
  el("access").hidden = !config.requiresToken;
  el("model").textContent = " · " + config.model + " · 单次最多 " + config.maxSeconds + " 秒";
  if (!config.configured) el("notice").textContent = "服务端尚未配置百炼 API Key 和业务空间";
  render("IDLE");
} catch {
  el("notice").textContent = "读取服务配置失败，请检查后端服务";
  render("ERROR");
}
