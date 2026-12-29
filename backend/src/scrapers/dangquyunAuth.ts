/// <reference lib="dom" />
import fs from "fs";
import path from "path";
import { Browser, BrowserContext, Page, chromium } from "playwright";
import { config } from "../config";
import { launchChromiumWithFallback } from "./browserLauncher";

const AUTH_DIR = path.join(__dirname, "../../.auth");
const STATE_PATH = path.join(AUTH_DIR, "dangquyun-state.json");
const DEBUG_DIR = path.join(AUTH_DIR, "debug");

function ensureDirs() {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  if (config.dangquyun.debug) fs.mkdirSync(DEBUG_DIR, { recursive: true });
}

// 很多现代网页有长期在跑的心跳请求/埋点/websocket，永远不会真正"网络空闲"，
// 所以这里不等 networkidle，只等 DOM 就绪。当曲云是基于 Next.js + Module Federation
// 的微前端架构（首屏要加载几十个 JS chunk 再渲染进 #__next），首次渲染明显慢于普通网页，
// 因此不用固定延时，而是轮询等到页面（或内嵌的子 frame，如果真的有的话）上出现可见文字为止，
// 并把整体超时放宽到 4 分钟（当曲云页面加载普遍偏慢）
async function gotoAndSettle(page: Page, url: string) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 240000 });

  const deadline = Date.now() + 240000;
  while (Date.now() < deadline) {
    try {
      for (const frame of page.frames()) {
        const text = await frame
          .evaluate(() => document.body?.innerText?.trim().length ?? 0)
          .catch(() => 0);
        if (text > 0) {
          await page.waitForTimeout(1500);
          return;
        }
      }
    } catch {
      // 页面这期间又发生了一次内部跳转/刷新，执行上下文失效，当作"还没准备好"继续等
    }
    await page.waitForTimeout(800);
  }
}

async function dumpDebug(context: BrowserContext, label: string) {
  if (!config.dangquyun.debug) return;
  ensureDirs();
  const page = context.pages()[0];
  if (!page) return;
  const stamp = Date.now();
  try {
    await page.screenshot({ path: path.join(DEBUG_DIR, `${stamp}-${label}.png`), fullPage: true });
    fs.writeFileSync(path.join(DEBUG_DIR, `${stamp}-${label}.html`), await page.content());
    // page.frames() 里第一个就是主页面本身，后面才是真正嵌套的子 iframe（如果有的话）；
    // 如果确实有子 iframe，主页面 HTML 只能看到 <iframe src="..."> 这层壳，要看子 frame 各自的 HTML
    const frames = page.frames();
    for (let i = 1; i < frames.length; i++) {
      try {
        fs.writeFileSync(path.join(DEBUG_DIR, `${stamp}-${label}-childframe${i}.html`), await frames[i].content());
      } catch {
        // 跨域 iframe 等场景可能拿不到内容，跳过
      }
    }
    console.log(
      `[dangquyun] 调试信息已保存: .auth/debug/${stamp}-${label}.{png,html}` +
        (frames.length > 1 ? `（另有 ${frames.length - 1} 个子 iframe 的 HTML）` : "（页面本身没有子 iframe）")
    );
  } catch (e) {
    console.warn(`[dangquyun] 保存调试信息失败（${label}）`, (e as Error).message);
  }
}

// 粗略判断当前页面是不是登录页：URL 含 login/signin 关键字，或页面上有明显的密码输入框
async function looksLikeLoginPage(context: BrowserContext): Promise<boolean> {
  const page = context.pages()[0];
  if (!page) return true;
  const url = page.url();
  if (/login|signin|sso/i.test(url)) return true;
  const passwordInput = await page.locator('input[type="password"]').count();
  return passwordInput > 0;
}

// 当曲云登录页默认展示「企业微信扫码」页签，账号/密码表单要点「工号密码登录」或
// 「返回普通账号登录」之后才会渲染出来。不先切换就直接找输入框，会一直找不到密码框
async function hasVisiblePasswordInput(page: Page): Promise<boolean> {
  return (await page.locator('input[type="password"]:visible').count()) > 0;
}

async function switchToPasswordLogin(page: Page): Promise<void> {
  const deadline = Date.now() + 30000;
  const entries = [
    () => page.getByRole("button", { name: /返回普通账号登录/ }),
    () => page.getByRole("tab", { name: /工号密码登录/ }),
    () => page.getByText(/返回普通账号登录/),
    () => page.getByText(/工号密码登录/),
  ];
  while (Date.now() < deadline) {
    if (await hasVisiblePasswordInput(page)) return;
    for (const make of entries) {
      try {
        const loc = make();
        if ((await loc.count()) > 0 && (await loc.first().isVisible().catch(() => false))) {
          await loc.first().click({ timeout: 3000 }).catch(() => {});
          await page.waitForTimeout(1000);
          if (await hasVisiblePasswordInput(page)) return;
        }
      } catch {
        // 这一种入口不可用，继续尝试下一种
      }
    }
    await page.waitForTimeout(800);
  }
}

async function performLogin(context: BrowserContext) {
  const page = context.pages()[0] ?? (await context.newPage());
  const loginUrl = config.dangquyun.loginUrl || config.dangquyun.targetUrl;

  console.log(`[dangquyun] 未检测到有效登录态，开始登录流程: ${loginUrl}`);
  await gotoAndSettle(page, loginUrl);

  // 先切到账号密码登录方式（默认是企业微信扫码），再等密码框渲染出来
  await switchToPasswordLogin(page);

  // 登录页是 React 客户端渲染（页面骨架里页脚版权信息等文字先于登录表单出现），
  // gotoAndSettle 的"页面有文字就算就绪"判断会提前满足，账号/密码输入框此时可能还没挂载，
  // 需要单独等输入框真正出现在 DOM 里
  try {
    await page.waitForSelector('input[type="password"]:visible', { timeout: 240000 });
  } catch {
    // 等不到就继续走后面的兜底逻辑（会截图并报出"找不到输入框"的错误，方便排查）
  }
  await dumpDebug(context, "login-page-before-fill");

  // 只取可见输入框：登录页里可能还残留隐藏域的输入框，按 DOM 顺序取第一个会填错地方
  const usernameCandidates = [
    page.locator('input[type="text"]:visible, input[type="tel"]:visible, input[type="email"]:visible'),
    page
      .locator(
        'input:not([type="password"]):not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):visible'
      )
      .first(),
  ];
  const passwordCandidates = [page.locator('input[type="password"]:visible')];

  let usernameFilled = false;
  for (const locator of usernameCandidates) {
    if ((await locator.count()) > 0) {
      await locator.first().fill(config.dangquyun.username);
      usernameFilled = true;
      break;
    }
  }
  let passwordFilled = false;
  for (const locator of passwordCandidates) {
    if ((await locator.count()) > 0) {
      await locator.first().fill(config.dangquyun.password);
      passwordFilled = true;
      break;
    }
  }

  if (!usernameFilled || !passwordFilled) {
    await dumpDebug(context, "login-page-fields-not-found");
    throw new Error(
      "找不到账号/密码输入框，登录页结构可能跟预期不一致。请查看 backend/.auth/debug/ 下的截图和 HTML，把结构发回来调整选择器。"
    );
  }

  await dumpDebug(context, "login-page-after-fill");

  // 提交按钮优先取表单里的 submit 按钮：页面上还有「渠成企业登录」「钉钉登录」这类
  // 同样是按钮、名字里也带“登录”的入口，按名字模糊匹配会点错成切换登录方式
  const submitCandidates = [
    page.locator('button[type="submit"]:visible'),
    page.getByRole("button", { name: /^\s*登\s*录\s*$/ }).filter({ visible: true }),
    page.getByRole("button", { name: /登录|登陆|log ?in|sign ?in/i }).filter({ visible: true }),
  ];
  let clicked = false;
  for (const locator of submitCandidates) {
    if ((await locator.count()) > 0) {
      await locator.first().click();
      clicked = true;
      break;
    }
  }
  if (!clicked) {
    await dumpDebug(context, "login-submit-not-found");
    throw new Error("找不到登录按钮，请查看 backend/.auth/debug/ 下的截图和 HTML 调整选择器。");
  }

  // 提交后按钮通常会有一小段"加载中"状态（接口请求进行中），不能按固定时间死等，
  // 改成轮询：每隔 800ms 检查一次是否已经跳出登录页，最多等 4 分钟（当曲云页面加载普遍偏慢）
  const pollDeadline = Date.now() + 240000;
  while (Date.now() < pollDeadline) {
    if (!(await looksLikeLoginPage(context))) break;
    await page.waitForTimeout(800);
  }
  await dumpDebug(context, "after-submit");

  if (await looksLikeLoginPage(context)) {
    throw new Error("提交登录后仍停留在疑似登录页，账号密码或选择器可能不正确，请检查 backend/.auth/debug/ 下的截图。");
  }

  console.log("[dangquyun] 登录成功，保存登录态");
  ensureDirs();
  await context.storageState({ path: STATE_PATH });
}

// 去掉查询字符串和结尾斜杠再比较，容忍页面自己附加的无关参数/尾部斜杠差异
// （跟 dangquyunScraper.ts 里那份保持同样口径）
function normalizeUrl(url: string): string {
  return url.split("?")[0].replace(/\/+$/, "");
}

export async function getAuthenticatedContext(browser: Browser): Promise<BrowserContext> {
  ensureDirs();
  const hasState = fs.existsSync(STATE_PATH);
  const context = await browser.newContext(hasState ? { storageState: STATE_PATH } : {});
  const page = await context.newPage();

  await gotoAndSettle(page, config.dangquyun.targetUrl);

  // 登录态失效不一定表现为"跳回登录页"：实测保存的登录态过期后，当曲云是把你重定向到
  // 首页（tabs/home）这种看着已登录的页面，此时 looksLikeLoginPage 是 false，
  // 光靠它判断会误以为登录态还有效，接着抓下去就会因为停在错误页面而失败，而且重跑多少次
  // 都一样（每次都复用同一份过期登录态）。所以再补一个判断：没停在目标页面同样视为登录态失效
  const landedOnTarget = normalizeUrl(page.url()) === normalizeUrl(config.dangquyun.targetUrl);
  if ((await looksLikeLoginPage(context)) || !landedOnTarget) {
    if (hasState && landedOnTarget === false) {
      console.log(`[dangquyun] 已保存的登录态疑似失效（当前停在 ${page.url()}），重新登录`);
    }
    await performLogin(context);
    // 登录后重新跳转到目标页面
    await gotoAndSettle(page, config.dangquyun.targetUrl);
    if (await looksLikeLoginPage(context)) {
      await dumpDebug(context, "still-login-after-relogin");
      throw new Error("登录后仍无法进入目标页面，请检查账号密码或目标地址是否正确。");
    }
  } else {
    console.log("[dangquyun] 复用已保存的登录态，跳过登录流程");
  }

  return context;
}

export async function launchBrowser(): Promise<Browser> {
  return launchChromiumWithFallback({
    headless: !config.dangquyun.debug,
    channel: config.dangquyun.browserChannel,
  });
}
