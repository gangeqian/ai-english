export class RealtimeClient {
  constructor(audio, callbacks) {
    this.audio = audio;
    this.cb = callbacks;
    this.abort = new AbortController();
    this.channels = new Set();
  }

  async start(session, token, maxSeconds) {
    // Adapted from the Alibaba Cloud browser WebRTC integration example.
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("麦克风需要 localhost 或 HTTPS");
    this.pc = new RTCPeerConnection({iceServers: []});
    this.remote = new MediaStream();
    this.sender = this.pc.addTransceiver("audio", {direction: "sendrecv"}).sender;
    this.pc.ondatachannel = ({channel}) => this.bind(channel, session);
    this.bind(this.pc.createDataChannel("oai-events"), session);
    this.pc.onconnectionstatechange = () => {
      if (this.closed) return;
      const state = this.pc.connectionState;
      if (state === "connected") {
        this.cb.mark("rtc.connected");
        this.initialize(session);
      }
      if (["failed", "disconnected", "closed"].includes(state)) {
        this.cb.fail("WebRTC 连接中断，请重新连接", true);
      }
    };
    this.pc.ontrack = ({track}) => {
      if (this.closed || track.kind !== "audio") return;
      this.remote.addTrack(track);
      this.audio.srcObject = this.remote;
      this.cb.media("remote", this.remote);
      this.audio.play().catch(() => {
        if (!this.closed && this.audio.paused) this.cb.mark("playback.blocked");
      });
    };
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1},
      video: false
    });
    if (this.closed) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    this.local = stream;
    this.cb.media("local", stream);
    this.cb.mark("connection.start");
    this.setupTimer = setTimeout(() => this.cb.fail("连接或模型初始化超时"), 35000);
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await this.waitForIce();
    const response = await fetch("/api/realtime/sdp", {
      method: "POST",
      headers: {"Content-Type": "application/sdp", ...(token && {Authorization: "Bearer " + token})},
      body: this.pc.localDescription.sdp,
      signal: this.abort.signal
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || "SDP 请求失败");
    const sdp = (await response.text()).trim().replace(/\r?\n/g, "\r\n") + "\r\n";
    if (!this.closed) {
      this.sessionTimer = setTimeout(this.cb.expire, maxSeconds * 1000);
      await this.pc.setRemoteDescription({type: "answer", sdp});
    }
  }

  waitForIce() {
    return new Promise((resolve, reject) => {
      const signal = this.abort.signal;
      const finish = error => {
        clearTimeout(timer);
        this.pc.removeEventListener("icegatheringstatechange", check);
        signal.removeEventListener("abort", cancel);
        if (error) reject(error);
        else resolve();
      };
      const check = () => {
        if (this.pc.iceGatheringState === "complete") finish();
      };
      const cancel = () => finish(new Error("会话已结束"));
      const timer = setTimeout(() => finish(new Error("ICE 收集超时")), 15000);
      this.pc.addEventListener("icegatheringstatechange", check);
      signal.addEventListener("abort", cancel, {once: true});
      if (signal.aborted) cancel();
      else check();
    });
  }

  bind(channel, session) {
    this.channels.add(channel);
    channel.onopen = () => {
      if (this.closed) return;
      this.cb.mark("channel.open");
      this.initialize(session);
    };
    channel.onclose = () => {
      if (!this.closed && channel === this.channel) this.cb.fail("模型事件通道已断开", true);
    };
    channel.onmessage = async ({data}) => {
      if (this.closed) return;
      try {
        const event = JSON.parse(data);
        if (typeof event.type !== "string") return;
        if (event.type === "session.created" && !this.updateSent) {
          this.channel = channel;
          this.initialize(session);
        }
        this.cb.event(event);
        if (event.type === "session.updated" && this.updateSent && !this.attaching && !this.closed) {
          this.attaching = true;
          await this.sender.replaceTrack(this.local.getAudioTracks()[0]);
          if (this.closed) return;
          clearTimeout(this.setupTimer);
          this.cb.ready();
        }
      } catch {
        if (!this.closed) this.cb.fail("模型事件处理失败或无法启用麦克风");
      }
    };
  }

  initialize(session) {
    if (this.updateSent || this.pc.connectionState !== "connected" || this.channel?.readyState !== "open") return;
    this.updateSent = true;
    this.cb.mark("session.update");
    this.send("session.update", {session});
  }

  send(type, fields = {}) {
    if (this.closed || this.channel?.readyState !== "open") return;
    const eventId = "event_" + crypto.randomUUID();
    this.channel.send(JSON.stringify({event_id: eventId, type, ...fields}));
    return eventId;
  }

  mute(muted) {
    this.local?.getAudioTracks().forEach(track => { track.enabled = !muted; });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.setupTimer);
    clearTimeout(this.sessionTimer);
    this.abort.abort();
    this.local?.getTracks().forEach(track => track.stop());
    this.remote?.getTracks().forEach(track => track.stop());
    this.channels.forEach(channel => channel.close());
    this.pc?.close();
    this.audio.pause();
    this.audio.srcObject = null;
  }
}
