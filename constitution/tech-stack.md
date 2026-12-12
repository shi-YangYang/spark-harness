# 技术栈

Node.js 24.24（见 .nvmrc），npm 锁文件，TypeScript ESM。src/relay 使用 node:http、node:sqlite；
src/studio 是本机 HTTP 与会话编排，src/sdk 接入独立的 SDK 子进程，src/shared 放协议与客户端。
web/src 使用 React、Vite、beUI、Lucide；浏览器只访问本地工作台，模型使用可配置的兼容接口。
tests 使用 node:test 与 Playwright。docs 存放产品资料。标准命令：npm ci、npm run dev、npm run lint、
npm run typecheck、npm test、npm run build、npm run test:e2e。使用 ESLint 并沿用现有格式。
npm start 同时运行中转和工作台，npm run relay 与 npm run studio 支持独立部署。远程中转必须使用 TLS 反代。
