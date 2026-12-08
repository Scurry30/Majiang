const version = require('./package.json').version;

module.exports = (env, argv) => {
    const prod = !!argv && argv.mode === 'production';

    return {
        entry:  {
            majiang:   './src/js/majiang.js',
            index:     './src/js/index.js',
            autoplay:  './src/js/autoplay.js',
            netplay:   './src/js/netplay.js',
            rule:      './src/js/rule.js',
            paipu:     './src/js/paipu.js',
            paili:     './src/js/paili.js',
            hule:      './src/js/hule.js',
            drill:     './src/js/drill.js',
            dapai:     './src/js/dapai.js',
            paiga:     './src/js/paiga.js',
            online:    './src/js/online.js',
        },
        output: {
            path:     __dirname + '/dist/js/',
            filename: `[name]-${version}.js`
        },
        // 只有生产构建才压缩：dev 构建不必依赖 terser-webpack-plugin
        optimization: prod
            ? { minimizer: [ new (require('terser-webpack-plugin'))({extractComments: false}) ] }
            : {},
    };
};
