// 设备端没有 Chromium 时的 puppeteer 兼容桩：import 阶段正常，真正 launch/connect 才报错
const MESSAGE = '当前设备未内置 Chromium，网页登录 / 浏览器抓取类功能不可用';

const api = {
  launch: async () => { throw new Error(MESSAGE); },
  connect: async () => { throw new Error(MESSAGE); },
  executablePath: () => '',
  defaultArgs: () => [],
  createBrowserFetcher: () => { throw new Error(MESSAGE); },
};

module.exports = api;
module.exports.default = api;
