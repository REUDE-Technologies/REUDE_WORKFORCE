'use strict';
const { settings } = require('./_access.js');
const { send } = require('./_lib.js');

module.exports = (req, res) => {
  if (req.method !== 'GET') return send(res, 405, { error: 'Use GET' });
  return send(res, 200, settings());
};
