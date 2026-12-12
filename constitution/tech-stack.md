# 技术栈

Node.js 24.24.0（.nvmrc），npm 锁文件，TypeScript ESM。src/relay 使用 node:http、node:sqlite；
src/studio 组装原生 Web 宿主和团队插件，src/sdk 接入独立 SDK 子进程，src/shared 放协议与客户端。
工作台直接运行同版 Web Profile 和浏览器发行包。web/src 仅为原生 Client 插件，复用宿主 React、
UI 原语与插槽，不渲染应用外壳。tests 使用 node:test 与 Playwright。docs 存放产品资料。
标准命令：npm ci、npm run dev、npm run lint、npm run typecheck、npm test、npm run build、
npm run test:e2e。使用 ESLint，沿用现有格式。npm start 同时运行中转和本机原生工作台，
npm run relay 与 npm run studio 支持独立启动。远程中转必须使用 TLS 反代。
