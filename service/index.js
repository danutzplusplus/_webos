// webOS JS service entry point: exposes api.js as luna methods on
// luna://com.brave.youtube.service/<method>.
'use strict';

const Service = require('webos-service');
const pkgInfo = require('./package.json');
const api = require('./api');

const service = new Service(pkgInfo.name);

Object.keys(api).forEach((method) => {
  service.register(method, (message) => {
    api[method](message.payload || {})
      .then((result) => message.respond(Object.assign({ returnValue: true }, result)))
      .catch((err) => message.respond({ returnValue: false, errorCode: -1, errorText: err.message }));
  });
});

// While the app holds this subscription, webOS keeps the service (and its
// loaded engine) alive instead of stopping it when idle.
const keepAlive = new Map();
service.register(
  'keepAlive',
  (message) => {
    if (!message.isSubscription) {
      message.respond({ returnValue: true, subscribed: false });
      return;
    }
    const timer = setInterval(() => message.respond({ returnValue: true, alive: true }), 20000);
    keepAlive.set(message.uniqueToken, timer);
    message.respond({ returnValue: true, subscribed: true });
  },
  (message) => {
    clearInterval(keepAlive.get(message.uniqueToken));
    keepAlive.delete(message.uniqueToken);
  }
);
