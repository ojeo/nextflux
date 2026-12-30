import { isDesktopRuntime } from "@/desktop/runtime";

async function boot() {
  let aiApiKey = "";
  if (isDesktopRuntime()) {
    // Must run before any auth/settings module reads LocalStorage so legacy
    // plaintext credentials are verified in DPAPI storage and stripped first.
    const { prepareDesktop } = await import("@/desktop/credentials.js");
    const prepared = await prepareDesktop();
    aiApiKey = prepared.aiApiKey;
  }
  const { startApp } = await import("@/bootstrap.jsx");
  startApp({ aiApiKey });
}

boot().catch((error) => {
  console.error("Nextflux failed to start", error);
  const root = document.getElementById("root");
  if (!root) return;
  root.textContent = "";
  const wrapper = document.createElement("div");
  wrapper.style.cssText =
    "font-family:system-ui,sans-serif;padding:32px;max-width:760px;margin:0 auto;line-height:1.6;";
  const title = document.createElement("h1");
  title.textContent = "Nextflux 启动失败 / Failed to start";
  const detail = document.createElement("p");
  detail.textContent =
    error?.message ||
    "无法读取应用配置或凭据。请检查便携目录是否可写，然后重试。";
  const hint = document.createElement("p");
  hint.textContent =
    "如果问题持续出现，请查看 data/logs/nextflux.log；请勿将包含凭据的 data/credentials 发给他人。";
  wrapper.append(title, detail, hint);
  root.append(wrapper);
});

