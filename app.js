var config = require('./config.js');

App({
    onLaunch() {
        if (config.cloudEnv && wx.cloud) {
            wx.cloud.init({ env: config.cloudEnv, traceUser: true });
            this.globalData.cloudReady = true;
        }
    },
    globalData: {
        appName: '升级 · 拖拉机',
        cloudReady: false,
    },
});
