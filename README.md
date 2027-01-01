<div align="center">

<img src="public/img/icon_128_no_pad.png" width="56" height="56" alt="Akshara" />

# Akshara (अक्षर)

Learn to read and write Indian scripts stroke by stroke — with live drawing feedback, audio pronunciations, and guided lessons.

<p>
  <a href="https://akshara.thesanskritchannel.org/"><img src="docs/assets/btn-web.svg" height="38" alt="Try Web App" /></a>
</p>

<sub><a href="https://akshara.thesanskritchannel.org/">akshara.thesanskritchannel.org</a> &nbsp;·&nbsp; Practice Devanagari, Kannada, Telugu, Malayalam, Tamil, Bengali &amp; more</sub>

</div>

## Features

- **Interactive stroke canvas** — Draw characters directly on screen with real-time stroke tracking, vector path guidance, and layout feedback.
- **Audio pronunciation** — Hear each letter and example word with interactive audio playback and waveform display.
- **Structured lessons** — Work through characters, categories, and vocabulary step by step across light and dark themes.
- **Multilingual & multi-script support** — Switch between scripts and interface languages with built-in [Lipi Lekhika](https://lipilekhika.in) transliteration:
  - **Scripts:** Devanagari, Kannada, Malayalam, Telugu, Odia, Bengali, Gujarati, Tamil, Gurumukhi, Sinhala, and Latin.
  - **Languages:** Hindi, Sanskrit, Kannada, Malayalam, Telugu, Odia, Bengali, Gujarati, Marathi, Nepali, Tamil, Punjabi, Sinhala, and English.
- **Lesson studio (admin)** — Create, organize, and edit scripts, categories, lessons, letters, images, and audio assets, with AI-assisted asset and content workflows.

---

## Technical Overview

### Technology Stack

- **Meta-Framework:** [TanStack Start](https://tanstack.com/router/latest/docs/start/overview) with [Vite](https://vite.dev/) and [Nitro](https://nitro.unjs.io/)
- **Runtime & Package Manager:** [Bun](https://bun.sh/)
- **Frontend:** React 19, TypeScript, Tailwind CSS v4, shadcn/ui, Framer Motion, [Jotai](https://jotai.org/)
- **Canvas & Audio:** `react-konva`, `perfect-freehand`, `wavesurfer.js`, `lipilekhika`
- **Data Fetching:** [TanStack Query](https://tanstack.com/query/latest) and [tRPC](https://trpc.io/)
- **Database:** [PostgreSQL](https://www.postgresql.org/) (PlanetScale Postgres, `postgres.js` over TCP by default; HTTP only for public data-collection writes) with [Drizzle ORM](https://orm.drizzle.team/)
- **Auth, Cache & Storage:** Better Auth, Upstash Redis (cache & rate limiting), AWS S3 + CloudFront
- **AI:** Vercel AI SDK with OpenAI and Vercel AI Gateway

### Directory Structure

```text
akshara/
├── .agents/                 # AI assistant configurations and skills
├── public/                  # Public static assets
└── src/
    ├── api/                 # API controllers, server routes, tRPC routers
    ├── components/          # Shared React UI components (shadcn/ui)
    ├── db/                  # Drizzle ORM schema, migrations, connection setup
    │   ├── schema.ts        # Database schema definitions
    │   └── migrations/      # Drizzle migration files
    ├── fonts/               # Variable webfonts for Indic scripts
    ├── lib/                 # Third-party configuration wrappers (S3, Auth, etc.)
    ├── routes/              # TanStack Router folder routing tree
    │   ├── (auth)/          # Authentication & protected admin screens
    │   ├── (public)/        # Landing page, public interactive learn screens
    │   └── api.trpc.$.ts    # tRPC API gateway endpoint
    ├── state/               # Jotai global atoms, language lists, React Query client
    ├── tools/               # Drawing algorithms, vector calculation, Lipi Lekhika integration
    ├── utils/               # Common helper utilities
    ├── app.scss             # Global Sass stylesheet
    └── styles.css           # Global Tailwind utility rules
```

### Local Development

<details>
<summary><strong>Prerequisites, environment variables, database &amp; checks</strong></summary>

#### Prerequisites

- [Bun](https://bun.sh/)
- A PostgreSQL database (local or hosted, e.g. PlanetScale)
- Optional credentials for external services (AWS S3, OpenAI, Upstash Redis)

#### Installation & Configuration

```sh
bun install
cp .env.example .env
```

| Variable | Description |
|---|---|
| `PG_DATABASE_URL` | PostgreSQL connection string |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | Credentials for S3 bucket asset storage |
| `AWS_S3_FILES_BUCKET_NAME` / `AWS_REGION` | Target S3 bucket name and AWS region |
| `VITE_AWS_CLOUDFRONT_URL` | CloudFront distribution URL linked to your S3 bucket |
| `VITE_TOOLS_URL` | Optional: Sanskrit Tools site URL for dictionary links |
| `OPENAI_API_KEY` / `AI_GATEWAY_API_KEY` | OpenAI key; AI Gateway key (local only, OIDC on Vercel) |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis credentials for caching |
| `VITE_BASE_URL` / `VITE_BETTER_AUTH_URL` | Host addresses for the app and Better Auth endpoints |

#### Database Setup & Migrations

```sh
bun run migration:generate     # Generate SQL migration files
bun run migration:push         # Apply migrations to PostgreSQL
```

#### Running & Building

```sh
bun run dev                    # Vite dev server on http://localhost:3000
bun run build                  # Build production bundle
bun run preview                # Preview production build
```

#### Testing & Quality Control

```sh
bun run check                  # TypeScript check
bun run format                 # Format (oxfmt)
bun run lint                   # Lint (oxlint; or bun run lint:fix)
bun run test                   # Vitest test suite
```

</details>
