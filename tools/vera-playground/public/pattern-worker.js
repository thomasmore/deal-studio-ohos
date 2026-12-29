'use strict';

let lastSource, pattern;
self.onmessage = ({ data: [source, value] }) => {
  if (source !== lastSource) {
    lastSource = source;
    try { pattern = new RegExp(source); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      pattern = null;
    }
  }
  self.postMessage(pattern ? pattern.test(value) : 'Invalid validation pattern');
};
