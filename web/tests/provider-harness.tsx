import React from "react";
import { createRoot } from "react-dom/client";
import { MediaPlayer, MediaProvider, type MediaPlayerInstance } from "@vidstack/react";
import { FusionProviderLoader } from "../src/lib/fusion/provider";
import { MoviSession } from "../src/lib/fusion/movi-session";
export async function mount(options: { blockUnmutedAudio?: boolean; recoverAutoplay?: boolean } = {}) {
  let session = await MoviSession.open(`${location.origin}/tests/fixtures/720p.mp4`, 0, "en");
  if (options.blockUnmutedAudio) session.player.isAudioBlockedSuspended = () => !session.player.getMuted();
  const host = document.createElement("div"); host.style.cssText = "position:relative;width:960px;height:540px"; document.body.append(host);
  let player: MediaPlayerInstance | null = null;
  const events: string[] = [];
  const root = createRoot(host);
  const render = () => root.render(<MediaPlayer key={session.url} ref={value => { player = value; }} src={{ src: session.url, type: "video/fusion" } as never} autoPlay onAutoPlayFail={() => {
    events.push("autoplay-blocked");
    if ((options.blockUnmutedAudio || options.recoverAutoplay) && player) { player.muted = true; void player.play(); }
  }} onTimeUpdate={detail => { if (events.length < 20) events.push(`time:${JSON.stringify(detail)}`); }} onCanPlay={() => events.push("canplay")} onPlay={() => events.push("play")} onPlaying={() => events.push("playing")} onError={error => events.push(`error:${JSON.stringify(error)}`)}><MediaProvider loaders={[FusionProviderLoader]} /></MediaPlayer>);
  render();
  return { get session() { return session; }, async replace() {
    session.destroy();
    session = await MoviSession.open(`${location.origin}/tests/fixtures/720p.mp4`, 0, "en");
    render();
  }, events, get player() { return player; }, destroy() { root.unmount(); session.destroy(); host.remove(); } };
}
