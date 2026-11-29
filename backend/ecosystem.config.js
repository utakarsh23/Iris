// pm2 settings for Iris on the server. Start with: pm2 start ecosystem.config.js
module.exports = {
    apps: [
        {
            name: "iris",
            script: "dist/index.js",
            cwd: __dirname,
            // Low-memory Node: cap the heap so V8 garbage-collects sooner instead of
            // growing, and prefer smaller memory use over raw speed.
            node_args: "--max-old-space-size=96 --optimize-for-size",
            // Safety net: if Iris ever grows past this, pm2 restarts it.
            max_memory_restart: "150M",
        },
    ],
};
