const dom = require("./dom");
const render = require("./render");
const {
  initialize,
  update,
  updateSync,
  updateAll,
  updateAllSync,
  destroy,
  destroySync,
} = require("./component-helpers");
const { setScheduler, getScheduler } = require("./scheduler-assignment");

module.exports = {
  dom,
  Fragment: dom.Fragment,
  render,
  initialize,
  update,
  updateSync,
  updateAll,
  updateAllSync,
  destroy,
  destroySync,
  setScheduler,
  getScheduler,
};
