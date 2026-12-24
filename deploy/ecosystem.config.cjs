// PM2 process file for the two Node programs.  On a machine run only the one it needs:
//   public web server (patient tracking):   pm2 start deploy/ecosystem.config.cjs --only track-online
//   hospital queue server (inside):         pm2 start deploy/ecosystem.config.cjs --only queue-server
// Settings (database, secrets) stay in each program's own .env file, never in this file.
const path = require('path')
const root = path.resolve(__dirname, '..')

module.exports = {
  apps: [
    {
      name: 'track-online',
      cwd: path.join(root, 'online'),
      script: 'src/index.js',
      node_args: '--max-old-space-size=512',
      env: { NODE_ENV: 'production', HOST: '127.0.0.1', PORT: '3100', TRUST_PROXY: '1' },
      max_memory_restart: '600M',
      autorestart: true,
      restart_delay: 3000,
      time: true,
      out_file: path.join(root, 'logs', 'track-online.out.log'),
      error_file: path.join(root, 'logs', 'track-online.err.log'),
      merge_logs: true
    },
    {
      name: 'queue-server',
      cwd: path.join(root, 'server'),
      script: 'src/index.js',
      env: { NODE_ENV: 'production', PORT: '3000', TRUST_PROXY: '1' },
      max_memory_restart: '800M',
      autorestart: true,
      restart_delay: 3000,
      time: true,
      out_file: path.join(root, 'logs', 'queue-server.out.log'),
      error_file: path.join(root, 'logs', 'queue-server.err.log'),
      merge_logs: true
    }
  ]
}
