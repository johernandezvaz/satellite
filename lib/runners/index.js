'use strict';

const { nextjs } = require('./nextjs');
const { fastapi } = require('./fastapi');
const { flask } = require('./flask');
const { django } = require('./django');

const RUNNERS = {
  nextjs,
  fastapi,
  flask,
  django,
};

function getRunner(kind) {
  const r = RUNNERS[kind];
  if (!r) throw new Error(`Tipo de servicio no soportado: ${kind}`);
  return r;
}

module.exports = { RUNNERS, getRunner };
