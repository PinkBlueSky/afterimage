// Loads the app's browser scripts into Node. They only need a global called `window`.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

globalThis.window = globalThis;
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null, setItem() {} }, configurable: true });
module.exports = function load(...names) {
  for (const name of names) {
    const file = join(__dirname, '..', 'js', `${name}.js`);
    vm.runInThisContext(readFileSync(file, 'utf8'), { filename: file });
  }
  return globalThis.App;
};
