# Components

- [Token dashboard](https://github.com/shi-YangYang/dsh-token-dashboard) 0.2.4:
  the local event fold, calendar, model helpers and pricing snapshot are adapted under
  [their own license](../src/plugins/vendor/token/LICENSE). Price data is a dated snapshot, not a bill.
- [Personal prompt plug-in](https://github.com/shi-YangYang/dsh-unregulated) 1.1.4:
  only the template formatter is adapted [under its license](../src/plugins/vendor/personal/LICENSE).
  The host patcher, command wrappers and bundled prompt are not installed or run.
- SDK client, protocol and runtime are installed by npm under their respective licenses.
  They are not copied into the repository.
- [beUI](https://beui.dev): the motion button and input are adapted from the local dashboard's
  beUI subset for React 19 and the workbench theme. [Component license](../web/src/beui/LICENSE).
