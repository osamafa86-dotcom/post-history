// قطع المسودة الآلية (ADR 0127) من الحزمة المجمّعة وقت البناء بالمتصفح المثبّت في الصورة: المقدّمة والخاتمة ProRes 4444
// معتمتين موسومتين BT.709، وصور PNG بمقاس الإطار (الشعار، والشريط السفلي، وطبقة الغلاف، وبطاقة التحذير، وجمل الترجمة)،
// ثم يركّبها FFmpeg في العامل (`media_worker.production`). شقيق `overlay.mjs` ولا يمسّه.
//
// - المعاملات من ملف JSON يكتبه العامل (المسار وحده في سطر الأوامر)، وتصل القالب `inputProps` لا نصًّا في HTML.
// - لا شبكة ولا مفتاح ترخيص (`licenseKey: null`)، كـ `overlay.mjs` (ADR 0091 البند 8)؛ والمتصفح مُمرَّر صراحةً.
// - لا يطبع شيئًا من المعاملات: مستوى سجلّ Remotion `error`، والفشل سطر واحد برمزه. العنوان الذي لا يتّسع يرميه
//   `calculateMetadata` قبل أي إطار، والصور التي تحمله تُرسم أولًا، فيخرج بالرمز 3 و`title_overflow` قبل أي عمل ثقيل.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openBrowser, renderFrames, renderMedia, renderStill, selectComposition } from '@remotion/renderer';

const EXIT_TITLE_OVERFLOW = 3;

const job = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const dir = process.cwd();
const common = { logLevel: 'error', browserExecutable: job.browser, chromiumOptions: {} };
const out = (name) => join(dir, name);
let browser;

const select = (id, inputProps) =>
  selectComposition({ ...common, serveUrl: job.serveUrl, id, inputProps, puppeteerInstance: browser });

const still = async (id, inputProps, output) => {
  const composition = await select(id, inputProps);
  await renderStill({
    ...common,
    serveUrl: job.serveUrl,
    composition,
    inputProps,
    output: out(output),
    imageFormat: 'png',
    frame: 0,
    overwrite: true,
    puppeteerInstance: browser,
    licenseKey: null,
  });
};

try {
  const { aspect, fps, outputs } = job;
  if (!['horizontal', 'vertical'].includes(aspect) || ![25, 30].includes(fps)) {
    throw Object.assign(new Error('unknown aspect or rate'), { name: 'UnknownTemplate' });
  }
  browser = await openBrowser('chrome', common);
  // ما يحمل العنوان أولًا: `title_overflow` قبل الصور الأخرى والمقدّمة
  if (outputs.lowerThird) {
    await still('Production-LowerThird', { aspect, title: job.title, location: job.location ?? null }, outputs.lowerThird);
  }
  await still('Production-CoverOverlay', { aspect, title: job.title }, outputs.cover);
  await still('Production-LogoBug', { aspect }, outputs.logo);
  if (outputs.warning) await still('Production-Warning', { aspect }, outputs.warning);
  // جمل الترجمة في جلسة صفحات واحدة: الإطار n هو الجملة n
  if (outputs.captions.length > 0) {
    const inputProps = { aspect, cues: outputs.captions.map((c) => c.lines) };
    const composition = await select('Production-Captions', inputProps);
    if (composition.durationInFrames !== outputs.captions.length) throw new Error('captions differ from the plan');
    await renderFrames({
      ...common,
      serveUrl: job.serveUrl,
      composition,
      inputProps,
      imageFormat: 'png',
      outputDir: null,
      onStart: () => {},
      onFrameUpdate: () => {},
      onFrameBuffer: (buffer, frame) => writeFileSync(out(outputs.captions[frame].out), buffer),
      puppeteerInstance: browser,
      concurrency: job.concurrency ?? null,
    });
  }
  for (const [id, output, frames] of [
    ['Production-Intro', outputs.intro, job.frames.intro],
    ['Production-Outro', outputs.outro, job.frames.outro],
  ]) {
    const inputProps = { aspect, fps };
    const composition = await select(id, inputProps);
    if (composition.durationInFrames !== frames || composition.fps !== fps) {
      throw new Error('composition timing differs from the plan');
    }
    await renderMedia({
      ...common,
      serveUrl: job.serveUrl,
      composition,
      inputProps,
      puppeteerInstance: browser,
      codec: 'prores',
      proResProfile: '4444',
      pixelFormat: 'yuv444p10le',
      imageFormat: 'png',
      colorSpace: 'bt709',
      muted: true,
      outputLocation: out(output),
      overwrite: true,
      concurrency: job.concurrency ?? null,
      licenseKey: null,
    });
  }
} catch (err) {
  const overflow = err?.code === 'title_overflow' || /title_overflow/.test(String(err?.message ?? ''));
  process.stderr.write(overflow ? 'title_overflow\n' : `production_failed ${err?.name ?? 'Error'}\n`);
  process.exitCode = overflow ? EXIT_TITLE_OVERFLOW : 1;
} finally {
  await browser?.close({ silent: true }).catch(() => {});
}
