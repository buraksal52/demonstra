# Deployment: 5 vCPU / 6 GB VPS with Coolify

**Rule: no domain and no published port until every check in step 3 and 4 is ticked.**
`docker-compose.yml` publishes no port by itself; assigning a domain in Coolify is what exposes the service.
Never disable the Chromium sandbox, the egress firewall or the proxy to make something work.

## 1. Host preparation

```sh
uname -m                                              # expect x86_64
nproc; free -h; df -h /
sysctl kernel.apparmor_restrict_unprivileged_userns   # Ubuntu 23.10+: note the value
```

- Firewall: allow only 22, 80, 443 from outside. Keep the Coolify dashboard (8000) off the public internet or restricted to your IP.
- Add 2 GB swap for image builds (the container itself has swap disabled by `memswap_limit`).
- With `apparmor_restrict_unprivileged_userns=1` (default on Ubuntu 24.04) the sandbox does not start under `apparmor=unconfined`. Install the narrow profile and set `DEMO_APPARMOR_PROFILE=demonstra`; do not change the sysctl or turn the sandbox off:
  `cp deploy/apparmor-demonstra /etc/apparmor.d/demonstra && apparmor_parser -r /etc/apparmor.d/demonstra`

## Private mode without Coolify or a domain

In a checkout on the server, with `DEMO_AUTH_PASSWORD`, `DEMO_PUBLIC_ORIGIN=http://127.0.0.1:8787` and `DEMO_APPARMOR_PROFILE=demonstra` in `.env` (mode 600):

```sh
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
```

Reach it from a workstation with `ssh -L 8787:127.0.0.1:8787 <user>@<server>`. Nothing listens on a public address.

## 2. Coolify resource

- New resource from the Git repository, build pack **Docker Compose**, compose file `/docker-compose.yml`.
- Do not use `docker-compose.local.yml` on the server.
- **Leave the domain field empty.**
- Environment (see `.env.example`):

| Variable | Value |
|---|---|
| `DEMO_AUTH_PASSWORD` | `openssl rand -base64 24`, stored as a secret |
| `DEMO_PUBLIC_ORIGIN` | the exact `https://…` origin that will be used |
| `DEMO_AUTH_USER` | optional, default `demonstra` |
| `DEMO_TRUST_PROXY` | `1` |
| `DEMO_APPARMOR_PROFILE` | `demonstra` on Ubuntu 23.10+ |

Limits fixed in the compose file: 1 concurrent analysis, 3 queued, 240 s timeout, 20 stored jobs, 4 CPU, 4 GiB, 1024 processes.

## 3. Container checks (before any domain)

On the server, with `C=$(docker ps -qf name=demonstra)`:

```sh
# options Coolify must not have dropped
docker inspect $C -f '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.HostConfig.CapAdd}} {{.HostConfig.SecurityOpt}} {{.HostConfig.Memory}} {{.HostConfig.NanoCpus}} {{.HostConfig.PidsLimit}} {{.HostConfig.ShmSize}} {{.HostConfig.Tmpfs}}'
docker port $C                      # must print nothing
docker logs $C | grep -E 'egress_firewall_installed|server_started'

# sandboxed Chromium as the unprivileged user
docker exec --user pwuser -e HOME=/tmp/home -w /app $C node -e "require('playwright').chromium.launch({chromiumSandbox:true}).then(async b=>{console.log('sandbox ok');await b.close()})"

# egress: the first must connect, all others must be refused
docker exec --user pwuser $C node -e "const n=require('net');for(const[h,p]of[['1.1.1.1',443],['1.1.1.1',8443],['169.254.169.254',80],['10.0.0.1',80],['172.17.0.1',80],['172.17.0.1',8000]]){const s=n.connect(p,h);s.setTimeout(5000,()=>{console.log(h,p,'timeout');s.destroy()});s.on('connect',()=>{console.log(h,p,'CONNECTED');s.destroy()});s.on('error',e=>console.log(h,p,e.code))}"
```

- [ ] `security_opt` shows the seccomp profile (Coolify may not resolve the relative path `./deploy/seccomp.json`; if it is missing, fix the path, do not use `seccomp=unconfined`)
- [ ] Read-only root, `cap_drop: ALL`, limits, tmpfs and shm are as in the compose file
- [ ] No published port
- [ ] Sandbox starts
- [ ] Only the public 443 probe connects
- [ ] Full tests pass natively: `docker build --target test -t demonstra:test .` then run `npm test` in it with the same security options
- [ ] One real analysis through an SSH tunnel or `docker exec` completes within 240 s

## 4. Before assigning the domain

- [ ] Strong password set; `DEMO_PUBLIC_ORIGIN` matches the domain exactly
- [ ] TLS issued by Coolify's proxy; plain HTTP redirects
- [ ] After assigning: without credentials `/api/v1/jobs` answers 401; a private target URL answers `non_public_address`
- [ ] Disk monitoring for the `demonstra-data` volume
- [ ] Image and dependency scan, secret scan of the repository history
- [ ] Owner decision on analysing third-party sites; independent security review not done

## Rollback

Remove the domain first (closes access), then redeploy the previous commit. Job data stays in the volume.
