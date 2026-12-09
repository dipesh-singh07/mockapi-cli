# mockapi-cli

Spin up a fake REST API server from any `db.json` file in seconds using pure Node.js (`node:http`).

## Features

- Exposes `GET`, `POST`, `PUT`, `PATCH`, and `DELETE` for every top-level array in `db.json`.
- Supports singleton object resources (`GET`, `PUT`, `PATCH`), e.g. `/profile`.
- Query helpers: field filtering (`?authorId=1`), full-text search (`?q=tips`), sorting (`?_sort=views&_order=desc`), and pagination (`?_page=1&_limit=2` with `X-Total-Count` header).
- CLI flags for `--port`, `--delay <ms>`, `--cors`, `--no-persist` (in-memory only), and `--routes <file>` (custom URL path rewriting).
- Atomic disk persistence when `--no-persist` is not set, plus clear JSON `400`/`404` errors.

![mockapi-cli demo](docs/demo.svg)

## Install

```bash
cd projects/mockapi-cli
npm install
npm run build
```

## Usage

Start the server with the included sample database:

```bash
npm start -- examples/db.json --port 3000 --cors
```

Sample output:

```text
mockapi listening on http://localhost:3000
  http://localhost:3000/posts
  http://localhost:3000/users
  http://localhost:3000/profile
```

Try a few requests:

```bash
# Inclusive numeric bounds and field exclusion can be combined.
curl "http://localhost:3000/posts?views_gte=10&views_lte=100&author_ne=Rohan"
curl "http://localhost:3000/posts?_sort=views&_order=desc&_page=1&_limit=2"
curl -X POST http://localhost:3000/posts -H "Content-Type: application/json" -d '{"title":"New Post","authorId":1,"views":0}'
curl -X PATCH http://localhost:3000/profile -H "Content-Type: application/json" -d '{"version":"1.0.1"}'
```

## Running tests

```bash
npm test
```

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and commit guidelines.

### Good first issues

1. Add `--watch` mode using `fs.watch` to reload `db.json` when edited externally.
2. Add range/operator query filters like `_gte`, `_lte`, and `_ne` (e.g. `?views_gte=100`).
3. Add a `--routes custom-routes.json` flag for custom URL path rewriting.

## Roadmap

- [ ] Nested resource routes (e.g. `/users/1/posts`)
- [ ] Static file hosting alongside API routes (`--static ./public`)
- [ ] Request logger middleware flag (`--verbose`)
