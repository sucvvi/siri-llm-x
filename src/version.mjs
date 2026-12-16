/** 打包时写入 package.json 的版本号，用于区分实际运行的各个脚本；直接运行源码时不标记版本。 */
export const SCRIPT_VERSION = typeof __SIRI_LLM_VERSION__ === "undefined" ? "" : __SIRI_LLM_VERSION__;
