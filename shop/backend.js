// shop/backend.js — the page's only way to the server: three callables in asia-east1. The test page replaces window.ShopBackend with an in-memory one.
(function () {
  'use strict';
  if (window.ShopBackend) return;
  var CFG = { apiKey: 'AIzaSyA1-fDeMCxTsUm29O49l954Ez5BqbyHijk', authDomain: 'barro-industries.firebaseapp.com', projectId: 'barro-industries', appId: '1:700081895848:web:265511313b4ff74575459d' }, fns = null;
  // Staff who are signed in to the operating system on this device are signed in here too: same address, same Firebase project.
  // Waiting for that answer matters while the shop is closed. A visitor simply has no sign-in, and the call goes out without one.
  var ready = null;
  function signedIn() {
    if (!ready) ready = new Promise(function (done) {
      var t = setTimeout(done, 6000), end = function () { clearTimeout(t); done(); };
      try { var off = window.firebase.auth().onAuthStateChanged(function () { off(); end(); }, end); } catch (e) { end(); }
    });
    return ready;
  }
  function call(name, data) {
    if (!fns) {
      if (!window.firebase || !window.firebase.initializeApp) return Promise.reject(new Error('Could not reach our server. Please check your connection and try again.'));
      window.firebase.initializeApp(CFG); fns = window.firebase.app().functions('asia-east1');
    }
    return signedIn().then(function () { return fns.httpsCallable(name)(data || {}); }).then(function (r) { return r.data; });
  }
  window.ShopBackend = { start: function () { return call('shopStart', {}); }, submit: function (d) { return call('shopSubmit', d); }, chat: function (d) { return call('shopChat', d); } };
})();
