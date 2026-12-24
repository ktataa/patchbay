'use strict';
// What each command-line tool needs to work inside a Patchguard profile.
// read / write: paths it needs (~ is your home folder). domains: hosts it must reach. ports: local ports it connects to.
// sockets: Unix sockets it talks to. note: what you should know. warn: what makes it risky.
// Tools that only work on files (jq, ripgrep, ffmpeg, sqlite…) need no entry: they run on the project as they are.
// what: what ticking it gives, in a few words. always: Claude Code needs it to work (git; Node, for its hooks, plugins and
// many MCP servers, and itself when installed with npm): it always runs, with what it needs, and isn't in the list to tick.
module.exports = [
  { id: 'aws', env: /^AWS_/, name: 'AWS CLI', what: "your AWS login and AWS's servers", category: 'Cloud', bins: ['aws'], read: ['~/.aws'], write: ['~/.aws/sso/cache', '~/.aws/cli/cache'],
    domains: ['*.amazonaws.com', '*.aws.amazon.com', '*.awsapps.com'], note: 'The agent can read the keys in ~/.aws, and send them to AWS only.' },
  { id: 'gcloud', env: /^(CLOUDSDK_|GOOGLE_APPLICATION_CREDENTIALS$|GOOGLE_CLOUD_|GCLOUD_)/, name: 'Google Cloud CLI', what: "your Google Cloud login and Google's APIs", category: 'Cloud', bins: ['gcloud'], read: ['~/.config/gcloud'], write: ['~/.config/gcloud'],
    domains: ['*.googleapis.com', 'accounts.google.com'], note: 'The agent can read your Google Cloud login, and send it to Google only.' },
  { id: 'vercel', env: /^VERCEL_/, name: 'Vercel CLI', what: "your Vercel login and Vercel's API", category: 'Cloud', bins: ['vercel'], read: ['~/Library/Application Support/com.vercel.cli', '~/.vercel'],
    domains: ['api.vercel.com', 'vercel.com'], note: 'The agent can read your Vercel token, and send it to Vercel only.' },

  { id: 'git', always: true, name: 'git (with your name and settings)', what: "your git name, email and settings", category: 'Code hosting', bins: ['git'], read: ['~/.gitconfig', '~/.config/git'],
    note: 'git works on the project without this. It adds your name, email and settings, so commits work.' },
  { id: 'github', env: /^(GH_|GITHUB_)/, name: 'GitHub (git push, pull, clone)', what: "GitHub over HTTPS: push, pull, clone", category: 'Code hosting', bins: ['git-credential-osxkeychain'], domains: ['github.com', '*.github.com', '*.githubusercontent.com'],
    note: 'Over HTTPS only: your SSH keys stay hidden. Pushing can send this project\'s code to any GitHub repository you can write to.' },
  { id: 'gh', env: /^(GH_|GITHUB_)/, keychain: true, name: 'GitHub CLI', what: "your GitHub login and GitHub's API", category: 'Code hosting', bins: ['gh'], read: ['~/.config/gh'], domains: ['github.com', 'api.github.com', '*.githubusercontent.com'],
    note: 'The agent can read your GitHub token, and send it to GitHub only.' },

  { id: 'node-nvm', always: true, name: 'Node.js', what: "node, and nvm's folder when it comes from nvm", category: 'Languages and packages', bins: ['node'], run: ['~/.nvm'],
    note: 'Needed when node comes from nvm, including for hooks and MCP servers that run on Node.' },
  { id: 'npm', env: /^(NPM_TOKEN|NODE_AUTH_TOKEN)$|^npm_config_.*(auth|token)/i, name: 'npm and npx', what: "the npm registry and npm's cache", category: 'Languages and packages', bins: ['npm', 'npx'], read: ['~/.npmrc'], write: ['~/.npm'], domains: ['registry.npmjs.org'],
    note: '~/.npmrc can hold a registry token.' },
  { id: 'pnpm', env: /^(NPM_TOKEN|NODE_AUTH_TOKEN)$|^npm_config_.*(auth|token)/i, name: 'pnpm', what: "the npm registry and pnpm's store", category: 'Languages and packages', bins: ['pnpm'], read: ['~/.npmrc', '~/Library/pnpm'], write: ['~/Library/pnpm/store', '~/Library/Caches/pnpm'],
    domains: ['registry.npmjs.org'] },
  { id: 'yarn', env: /^YARN_.*(AUTH|TOKEN)/, name: 'Yarn', what: "the npm registry and Yarn's cache", category: 'Languages and packages', bins: ['yarn'], read: ['~/.yarnrc', '~/.yarnrc.yml'], write: ['~/.yarn', '~/Library/Caches/Yarn'],
    domains: ['registry.yarnpkg.com', 'registry.npmjs.org'] },
  { id: 'bun', name: 'Bun', what: "the npm registry and Bun's cache", category: 'Languages and packages', bins: ['bun'], run: ['~/.bun'], write: ['~/.bun/install/cache'], domains: ['registry.npmjs.org'] },
  { id: 'python', env: /^(PIP_INDEX_URL|PIP_EXTRA_INDEX_URL|TWINE_)/, name: 'Python and pip', what: "PyPI, to install packages with pip", category: 'Languages and packages', bins: ['python3', 'pip3'], run: ['~/Library/Python'], read: ['~/.config/pip'],
    write: ['~/Library/Caches/pip'], domains: ['pypi.org', 'files.pythonhosted.org'] },
  { id: 'uv', env: /^UV_INDEX_|^UV_PUBLISH_/, name: 'uv', what: "PyPI and uv's cache", category: 'Languages and packages', bins: ['uv'], run: ['~/.local/share/uv'], read: ['~/.config/uv'], write: ['~/.cache/uv', '~/.local/share/uv'],
    domains: ['pypi.org', 'files.pythonhosted.org', 'github.com', 'objects.githubusercontent.com'] },
  { id: 'cargo', env: /^CARGO_REGISTR/, name: 'Rust and cargo', what: "crates.io and cargo's cache", category: 'Languages and packages', bins: ['cargo', 'rustc'], run: ['~/.rustup', '~/.cargo/bin'], read: ['~/.cargo'],
    write: ['~/.cargo/registry', '~/.cargo/git'], domains: ['crates.io', 'index.crates.io', 'static.crates.io'] },
  { id: 'go', name: 'Go', what: "Go's module proxy and cache", category: 'Languages and packages', bins: ['go'], run: ['~/go/bin'], read: ['~/go', '~/Library/Application Support/go'],
    write: ['~/go/pkg/mod', '~/Library/Caches/go-build'], domains: ['proxy.golang.org', 'sum.golang.org', 'storage.googleapis.com'] },

  { id: 'docker', env: /^DOCKER_/, name: 'Docker', what: "the Docker engine on this computer", category: 'Containers', bins: ['docker', 'docker-credential-osxkeychain', 'docker-credential-desktop'], read: ['~/.docker'], sockets: ['/var/run/docker.sock', '~/.docker/run/docker.sock'],
    warn: 'Docker can start a container with full access to your computer, so this opens everything.' },
  { id: 'kubectl', env: /^KUBECONFIG$/, name: 'kubectl', what: "your cluster credentials", category: 'Containers', bins: ['kubectl'], read: ['~/.kube'],
    note: 'The agent can read your cluster credentials. Add your cluster\'s address under Internet.' },
  { id: 'terraform', env: /^TF_(TOKEN_|VAR_)/, name: 'Terraform', what: "Terraform's registry and plugin cache", category: 'Containers', bins: ['terraform'], read: ['~/.terraform.d'], write: ['~/.terraform.d/plugin-cache'],
    domains: ['registry.terraform.io', 'releases.hashicorp.com'] },

  { id: 'postgres', env: /^PG(PASSWORD|PASSFILE|SERVICEFILE)$/, name: 'PostgreSQL on this computer', what: "a PostgreSQL database on this computer", category: 'Databases', bins: ['psql'], read: ['~/.pgpass', '~/.psqlrc'], ports: [5432],
    note: 'Reaches a database on this computer, port 5432. For a remote database, add its host under Internet.' },
  { id: 'redis', env: /^REDISCLI_AUTH$/, name: 'Redis on this computer', what: "Redis on this computer", category: 'Databases', bins: ['redis-cli'], ports: [6379] },

  { id: 'curl', name: 'curl and wget', what: "download from the sites the profile opens", category: 'Network', bins: ['curl', 'wget'] },
  { id: 'ssh', env: /^SSH_(AUTH_SOCK|AGENT_PID)$/, name: 'SSH, scp, rsync', what: "your SSH keys", category: 'Network', bins: ['ssh', 'scp', 'rsync'], read: ['~/.ssh'],
    warn: 'Opens your SSH private keys to the agent.', note: 'Add the hosts you connect to under Internet.' },

  { id: 'shell', name: 'Shell startup files', what: "your aliases and PATH, from your shell startup files", category: 'Shell', bins: [], read: ['~/.zshrc', '~/.zprofile', '~/.zshenv', '~/.bashrc', '~/.bash_profile', '~/.profile'],
    note: 'Brings your aliases and PATH into the agent\'s shell. These files often hold API keys: check yours first.' },
];
