// PM2: pm2 start ecosystem.config.cjs && pm2 save   (settings come from .env in this folder)
module.exports = { apps: [{ name: 'aiago-puller-24191', script: 'pull.js', cwd: __dirname, autorestart: true, restart_delay: 3000, time: true }] }
