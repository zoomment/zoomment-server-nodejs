**Requirements**

- [Node.js](https://nodejs.org/en/)
- [MongoDB](https://docs.mongodb.com/manual/administration/install-community/)

Clone the repository and install dependencies:

```
$ git clone https://github.com/zoomment/zoomment-server.git
$ cd zoomment-server
$ npm install
```

Copy and edit the `env` file:

```
$ cp .env.example .env
$ vim .env
```

### Optional environment variables

These are intentionally not listed in `.env.example` (dotenv-safe would then require them in every existing deployment):

- `TRUST_PROXY` – value for Express' [`trust proxy`](https://expressjs.com/en/guide/behind-proxies.html) setting. Unset/empty/`false` (default) means `X-Forwarded-For` is ignored. Set it when running behind a reverse proxy (nginx, Cloudflare, a load balancer), otherwise rate limiting sees every client as the proxy's IP. Accepts `true`, a hop count (e.g. `1`), or a list of trusted addresses/subnets (e.g. `loopback, 10.0.0.0/8`). **Previous versions hard-coded `1`; set `TRUST_PROXY=1` to keep that behaviour.**
- `MIGRATION` – set to `true` to run migrations and exit: deduplicates reactions and builds the unique `{ pageId, fingerprint }` reaction index; lowercases stored emails, merging accounts that differ only by case (run it once after deploying case-insensitive emails).

Run development:

```
$ npm run dev
```

Run production:

```
$ npm start
```

Stop production:

```
$ npm run kill
```

Run tests (needs a local MongoDB at `mongodb://localhost:27017`; uses and drops only the `zoomment_test_node` database):

```
$ npm test
```

## Docker

modify `.env.docker` to run with docker.

`JWT_SECRET` is not stored in `.env.docker`; docker-compose requires it from the host environment:

```
export JWT_SECRET=$(openssl rand -hex 32)
```

The API is published on `127.0.0.1:9547` only; expose it through a reverse proxy (and set `TRUST_PROXY`, e.g. `TRUST_PROXY=1 make up`).

### run mongo with docker

```
make dev
```

### build the docker image

```
make build
```

### start/stop system

To start

```
make up
```

To stop

```
make down
```
