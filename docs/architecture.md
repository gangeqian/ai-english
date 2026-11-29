# 技术架构

浏览器向 FastAPI 发送原始 Offer SDP。FastAPI 根据服务器环境变量向业务空间的 `/api/v1/webrtc/realtime` 发送请求并返回 Answer SDP。API Key 留在服务端。音频通过 WebRTC RTP 直达百炼，模型事件走 DataChannel。

`static/realtime-client.js` 按阿里云完整浏览器示例移植音频路径。创建 `oai-events` 并接收云端通道，沿收到 `session.created` 的通道发送配置。收到 `session.updated` 后调用 `replaceTrack`。每次开始创建独立连接，权限申请过程中结束时，也会释放随后授予的麦克风轨道。单次时长限制从提交 Answer 给浏览器开始，由网页执行。

`static/app.js` 管理教学设置、状态、字幕和调试界面。WebRTC 模式使用模型提供的声学或语义 VAD 与自动接话，手动打断仅在响应生成期间发送 `response.cancel`。浏览器原生 RTP 播放没有公开的逐响应清空命令。已进入缓冲区的旧音频可能继续短暂播放，真实打断行为需要联调验证。语速由教师 Prompt 引导。声学 VAD 的阈值和静音时间适用范围来自事件文档，语义 VAD 实际参数效果需要对比测试。

`static/audio-monitor.js` 以局部音量阈值和持续 250 毫秒静音估算播放边界。模型生成结束单独记录。远端首次 RTP 到达采用 500 毫秒统计轮询，只表示当前会话观察到的首次入站 RTP，可能包含静音。用户末次有声采样到 VAD 的差包含网络及检测延迟，局部音量会受背景噪声影响。打断统计依赖同一响应的结束状态和远端音量变化，未同时观测到的样本保持未确认。

官方参考 [WebRTC 接入及示例](https://help.aliyun.com/zh/model-studio/omni-realtime-webrtc-access)、[WebRTC 最佳实践](https://help.aliyun.com/zh/model-studio/best-practice-webrtc-omni-realtime)、[客户端事件](https://help.aliyun.com/zh/model-studio/client-events)、[服务端事件](https://help.aliyun.com/zh/model-studio/server-events)、[模型说明](https://help.aliyun.com/zh/model-studio/realtime)。
