import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
const browser = await chromium.launch({executablePath:process.env.PW_EXECUTABLE_PATH,args:['--autoplay-policy=no-user-gesture-required']});
const results=[];
const checkout=process.env.MME_CHECKOUT;
if(!checkout) throw new Error('Set MME_CHECKOUT to the original Marquee checkout at a198707');
for(const file of ['fusion-fixture.mp4','fusion-fixture.mkv']) {
  const page=await browser.newPage();
  await page.route('http://127.0.0.1:5174/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
  await page.goto('http://127.0.0.1:5174/');
  const result=await page.evaluate(async ({file,checkout})=>{
    const {MmeSession}=await import(`/@fs${checkout}/mme/sdk/src/session.ts`);
    const start=performance.now();
    const session=await MmeSession.open(`${location.origin}/${file}`,0,'en');
    const errors=[];
    session.onError=e=>errors.push(String(e));
    const video=document.createElement('video');document.body.append(video);
    const timeout=new Promise((_,reject)=>setTimeout(()=>reject(new Error('MME benchmark timed out')),25000));
    const playback=(async()=>{
      const first=new Promise(resolve=>video.requestVideoFrameCallback(()=>resolve(performance.now()-start)));
      video.src=session.url;session.bind(video);await video.play();const startupMs=await first;
      await new Promise(resolve=>setTimeout(resolve,2000));
      const before=performance.now();
      await new Promise(resolve=>{video.addEventListener('seeked',resolve,{once:true});video.currentTime=8;});
      const seekMs=performance.now()-before;
      await new Promise(resolve=>setTimeout(resolve,1200));
      const q=video.getVideoPlaybackQuality();
      return {startupMs,seekMs,totalFrames:q.totalVideoFrames,droppedFrames:q.droppedVideoFrames,position:video.currentTime,errors,userAgent:navigator.userAgent};
    })();
    try{return await Promise.race([playback,timeout]);} finally{video.pause();session.destroy();video.remove();}
  },{file,checkout}).catch(error=>({error:String(error)}));
  results.push({file,engine:'mme',...result});
  await page.close();
}
await browser.close();
writeFileSync('../docs/benchmarks/mme-baseline.json',JSON.stringify({revision:'a198707',date:new Date().toISOString(),results},null,2)+'\n');
