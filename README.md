# PrismIQ

<div align="center">

**Autonomous Multi-Tenant Competitive Intelligence & Strategic Decision Engine**

[![Next.js](https://img.shields.io/badge/Next.js-16%20App%20Router-black?logo=next.js)](https://nextjs.org/)
[![Python](https://img.shields.io/badge/Python-3.11%20%7C%203.12-blue?logo=python)](https://python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.115+-009688?logo=fastapi)](https://fastapi.tiangolo.com/)
[![LangGraph](https://img.shields.io/badge/LangGraph-8--Node%20Orchestrator-orange)](https://langchain-ai.github.io/langgraph/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind-CSS%203.4-38B2AC?logo=tailwind-css)](https://tailwindcss.com/)
[![License](https://img.shields.io/badge/License-MIT-green)](LICENSE)

*PrismIQ continuously surveils competitor ecosystems across multi-channel signals, suppresses noise with zero hallucination, scores enterprise threats across 6 strategic dimensions, and produces actionable counter-action playbooks for leadership, engineering, product, and sales teams.*

</div>

---

## 📑 Table of Contents

- [What is PrismIQ?](#-what-is-prismiq)
- [Why PrismIQ? (The Problem It Solves)](#-why-prismiq-the-problem-it-solves)
- [Core Features & Capabilities](#-core-features--capabilities)
- [Architecture & Processing Pipeline](#-architecture--processing-pipeline)
- [Multi-Provider LLM Engine & Cascade](#-multi-provider-llm-engine--cascade)
- [Multi-Tenant Isolation & Workspace Architecture](#-multi-tenant-isolation--workspace-architecture)
- [User Experience & Visual Interface](#-user-experience--visual-interface)
- [Tech Stack](#-tech-stack)
- [Getting Started / Quickstart](#-getting-started--quickstart)
  - [Prerequisites](#prerequisites)
  - [1. Clone Repository](#1-clone-repository)
  - [2. Backend Setup (FastAPI & LangGraph)](#2-backend-setup-fastapi--langgraph)
  - [3. Frontend Setup (Next.js 16)](#3-frontend-setup-nextjs-16)
  - [4. Environment Variables Guide](#4-environment-variables-guide)
- [Testing & Quality Assurance](#-testing--quality-assurance)
- [Project Directory Structure](#-project-directory-structure)
- [Security, Privacy & Data Isolation](#-security-privacy--data-isolation)

---

## 💡 What is PrismIQ?

**PrismIQ** is an enterprise-grade competitive intelligence platform that turns fragmented market signals into defensible, verified strategic decisions.

Instead of human analysts spending dozens of hours each week monitoring competitor blogs, GitHub repositories, job boards, arXiv papers, and pricing changes, PrismIQ automates the entire surveillance-to-action lifecycle:
1. **Surveils** multiple raw data channels continuously.
2. **Eliminates Noise** using programmatic heuristics and semantic deduplication.
3. **Corroborates Ground Truth** to avoid AI hallucination.
4. **Performs 6-Dimension Strategic Analysis** against your company's core assets.
5. **Generates Concrete Counter-Playbooks** categorized by department (Engineering, Sales, Product, Leadership) with strict execution deadlines.

---

## 🎯 Why PrismIQ? (The Problem It Solves)

| Traditional Competitive Analysis | PrismIQ Autonomous Engine |
| :--- | :--- |
| **Manual & Fragmented:** Engineers check GitHub, marketers watch social media, sales hears rumors. | **Unified 5-Channel Ingestion:** Automated surveillance across News/RSS, GitHub code/releases, ATS job boards, arXiv research, and pricing tiers. |
| **High Noise Ratio:** 90% of PR announcements and marketing fluff clutter attention. | **Two-Tier Noise Suppression:** Heuristic keyword filtering, cross-source corroboration, and confidence calibration. |
| **Uncalibrated Hallucinations:** Generic LLM prompts fabricate competitor plans or output generic summaries. | **Grounded Fact Ledger:** Strategic claims require cited primary source URLs and confidence scores before LLM synthesis. |
| **Vague Advice:** Reports end with generic advice ("keep monitoring"). | **Departmental Action Matrix:** Concrete actions mapped to Product, Engineering, Sales, and Leadership with SLA timeframes (e.g., within 5, 10, 14 days). |
| **Static & Stale:** Monthly PDF decks that become obsolete within 48 hours. | **Live Real-Time Telemetry:** Streaming sub-30s parallel pipeline runs with real-time UI status updates and on-demand deep analysis. |

---

## 🚀 Core Features & Capabilities

### 1. Multi-Channel Signal Ingestion
- **News & Announcements:** Currents API, RSS/Atom feeds, Google News topics, and PR wires.
- **GitHub Code & Velocity:** Tracks repository releases, tags, issue velocity, commits, and dependencies across target orgs.
- **Careers & ATS Talent Intelligence:** Probes hiring signals across Greenhouse, Ashby, and Lever to detect talent surges (e.g., hiring 15 LLM infrastructure engineers indicates an upcoming model rollout).
- **Research Radar (arXiv):** Daily surveillance of research papers, preprint citations, and breakthroughs matching competitor domains.
- **Pricing & Packaging:** Detects tier restructurings, price hikes, and feature-gating shifts.

### 2. 8-Node LangGraph Directed Pipeline
Structured workflow orchestrating data normalization, entity resolution, and structured synthesis:
- `Supervisor Node`: Coordinates run state and monitors execution budgets.
- `Monitoring Node`: Fan-out parallel collection across all configured signal sources.
- `Noise Suppression Node`: Filters trivial marketing fluff, duplicates, and unverified rumors.
- `Event Consolidation Node`: Groups related signals into canonical inflection events.
- `Strategic Analysis Node`: Assesses multi-threat vectors and generates 6-question matrix impacts.
- `Synthesis Node`: Computes calibrated confidence ratings based on primary source evidence.
- `Executive Report Node`: Synthesizes unified intelligence digests and alerts.
- `Delivery Node`: Dispatches real-time webhooks, cache records, and notification payloads.

### 3. Executive 6-Dimension Impact Matrix
For every verified event, PrismIQ evaluates:
1. **Affected Products:** Direct impact on target company's portfolio.
2. **Overlapping Segments:** Specific customer cohorts targeted (Enterprise, SMB, Developer).
3. **Competitor Advantage:** What edge the competitor gains from this move.
4. **Business Risk / Opportunity:** Downside exposure and exploitable gaps.
5. **Supporting Evidence:** Primary URLs, verified citations, and timestamps.
6. **Uncertain Assumptions:** Transparently listed unconfirmed factors and watchpoints.

### 4. Departmental Action Center & Playbooks
Every inflection generates actionable counter-moves:
- **Engineering:** Architectural audits, security reviews, feature benchmarks.
- **Sales:** Battlecards, objection-handling scripts, win/loss positioning.
- **Product:** Roadmap adjustments, parity gap prioritization.
- **Leadership:** Pricing counter-incentives, partner retention, strategic defense.

### 5. On-Demand Deep Intelligence Mode
- Clean overview layout engineered for executive dashboards (100% laptop screen zoom optimization).
- Avoids filler text: unanalyzed competitors display zero empty placeholder boxes or placeholder text.
- One-click **Analyze** button initiates targeted deep LLM analysis on-demand with persistent local caching.

---

## 🏗 Architecture & Processing Pipeline

```
  ┌────────────────────────────────────────────────────────────────────────┐
  │                           Data Ingestion                               │
  │   [Currents / RSS]   [GitHub API]   [ATS Jobs]   [arXiv]   [Pricing]   │
  └───────────────────────────────────┬────────────────────────────────────┘
                                      │ Parallel Async Fetch (ThreadPool)
                                      ▼
  ┌────────────────────────────────────────────────────────────────────────┐
  │                    LangGraph 8-Node Orchestration Engine               │
  │                                                                        │
  │   ┌──────────────┐     ┌──────────────┐     ┌──────────────────────┐   │
  │   │  Supervisor  │ ──► │  Monitoring  │ ──► │  Noise Suppression   │   │
  │   └──────────────┘     └──────────────┘     └──────────┬───────────┘   │
  │                                                        │               │
  │   ┌──────────────┐     ┌──────────────┐     ┌──────────▼───────────┐   │
  │   │  Synthesis   │ ◄── │   Analysis   │ ◄── │ Event Consolidation  │   │
  │   └──────┬───────┘     └──────────────┘     └──────────────────────┘   │
  │          │                                                             │
  │          ▼                                                             │
  │   ┌──────────────┐     ┌──────────────┐                                │
  │   │  Exec Report │ ──► │   Delivery   │                                │
  │   └──────────────┘     └──────────────┘                                │
  └───────────────────────────────────┬────────────────────────────────────┘
                                      │ Sub-30s Cached Output
                                      ▼
  ┌────────────────────────────────────────────────────────────────────────┐
  │                    FastAPI REST Layer (Port 8000)                      │
  │       /api/overview  •  /api/brief  •  /api/events  •  /api/signals    │
  │       /api/intelligence/{id}/analyze  •  /api/pipeline/status          │
  └───────────────────────────────────┬────────────────────────────────────┘
                                      │ Dynamic Tenant Context & Polling
                                      ▼
  ┌────────────────────────────────────────────────────────────────────────┐
  │                 Next.js 16 Dashboard UI (Port 3000)                    │
  │  [IntelligenceLoadingOrb]  [Interactive Drawer]  [Action Playbooks]    │
  └────────────────────────────────────────────────────────────────────────┘
```

---

## 🧠 Multi-Provider LLM Engine & Cascade

PrismIQ includes an enterprise LLM cascade designed for high throughput, minimal latency, and zero single-point-of-failure:

```
                  ┌───────────────────────────────┐
                  │    LLM Invocation Request     │
                  └──────────────┬────────────────┘
                                 │
                 ▼ (Primary: High Throughput)
   ┌───────────────────────────────────────────────────────────┐
   │                       Groq API                            │
   │  1. openai/gpt-oss-120b      (Deep reasoning & synthesis) │
   │  2. llama-3.3-70b-versatile  (Enterprise classification) │
   │  3. qwen/qwen3.8-27b         (Rapid structuring)         │
   │  4. llama-3.1-8b-instant     (Low-latency triage)         │
   │  5. openai/gpt-oss-20b       (Fallback structured node)  │
   └─────────────────────────────┬─────────────────────────────┘
                                 │ Failover / Rate Limit / Quota
                 ▼ (Secondary: Multimodal & Deep Context)
   ┌───────────────────────────────────────────────────────────┐
   │                     Google Gemini                         │
   │  1. gemini-2.5-flash         (Fast high-context analysis)│
   │  2. gemini-2.5-flash-lite    (High-efficiency extraction)│
   └─────────────────────────────┬─────────────────────────────┘
                                 │ Fallback (Air-Gapped / Offline)
                 ▼
   ┌───────────────────────────────────────────────────────────┐
   │             Deterministic Heuristic Engine                │
   │  Guaranteed JSON contract generation without external API  │
   └───────────────────────────────────────────────────────────┘
```

---

## 🏢 Multi-Tenant Isolation & Workspace Architecture

PrismIQ supports dynamic enterprise multi-tenancy:
- **Tenant Context (`tid`):** All queries, event stores, caches, and pipeline runs are strictly partitioned by tenant ID (e.g., Meesho, Vercel, Flipkart, OpenAI, Acme, or custom onboarding).
- **Workspace Switcher:** Users can seamlessly toggle between organizational contexts in the header. The system re-binds target company profiles, tracked competitors, and historical briefs instantly.
- **Custom Company Onboarding:** Add arbitrary companies with custom competitor matrices; the system validates targets and initializes dedicated isolated storage automatically.

---

## 🎨 User Experience & Visual Interface

- **IntelligenceLoadingOrb:** Interactive animated visual indicator showing active pipeline telemetry, stage progression, and elapsed time during pipeline sweeps.
- **Single-Screen Executive Density:** Clean, compact UI with zero wasted vertical whitespace, optimized for 100% laptop display zoom.
- **Grounded Source Badges:** Every claim is paired with verified source tags (News, GitHub, ATS, arXiv), publication timestamps, and direct citations.
- **Responsive Drawer:** Detailed source dossiers, full JSON raw telemetry, and exportable executive intelligence briefs.

---

## 🛠 Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS, Lucide React, Radix UI primitives |
| **Backend API** | FastAPI, Uvicorn, Python 3.11 / 3.12, Pydantic v2 |
| **Orchestration** | LangGraph, LangChain Core |
| **Data Ingestion** | HTTPX (Async), Feedparser, GitHub REST API, arXiv API, ATS Career Scrapers |
| **LLM Providers** | Groq (Llama 3.3, GPT-OSS, Qwen), Google Gemini (Gemini 2.5 Flash), Deterministic Fallbacks |
| **Database & Cache** | Supabase / PostgreSQL (pgvector compatible), Local Tenant JSON Cache |
| **Testing** | Pytest, Pytest-Asyncio, Playwright / Chrome DevTools |

---

## ⚡ Getting Started / Quickstart

### Prerequisites
- **Node.js:** v18.18.0 or later (v20+ recommended)
- **Python:** 3.11 or 3.12
- **Git**

### 1. Clone Repository
```bash
git clone https://github.com/your-username/PrismIQ.git
cd PrismIQ
```

### 2. Backend Setup (FastAPI & LangGraph)
```bash
# Navigate to backend directory
cd backend

# Create and activate virtual environment
python -m venv .venv

# Windows:
.venv\Scripts\activate
# Linux/macOS:
# source .venv/bin/activate

# Install dependencies
pip install -r requirements.txt

# Create your local environment configuration
cp .env.example .env
```

Start the backend API server:
```bash
python -m uvicorn src.api:app --host 127.0.0.1 --port 8000 --reload
```
*Backend Swagger Docs will be available at `http://127.0.0.1:8000/docs`.*

### 3. Frontend Setup (Next.js 16)
Open a new terminal in the project root:
```bash
# Navigate to frontend-v2
cd frontend-v2

# Install dependencies
npm install

# Start Next.js development server
npm run dev
```
*Frontend application will be accessible at `http://localhost:3000`.*

---

### 4. Environment Variables Guide

Configure your `backend/.env` file with your credentials. **Never commit actual API keys or credentials to Git.**

```env
# ==========================================
# Domain & Target Configuration
# ==========================================
TARGET_COMPANY=Vercel
COMPETITORS=Netlify,Cloudflare Pages,Cloudflare Workers
SOURCES=news,github,jobs,pricing,research

# ==========================================
# Database & Multi-Tenancy Configuration
# ==========================================
# (Optional) Supabase / PostgreSQL connection string
SUPABASE_DB_URL=postgresql://user:password@host:5432/postgres
OWNER_TENANT_ID=00000000-0000-0000-0000-000000000000

# ==========================================
# LLM Providers (At least one recommended)
# ==========================================
# Groq API Key (High-speed multi-model cascade)
GROQ_API_KEY=your_groq_api_key_here

# (Optional) Google Gemini API Key
GEMINI_API_KEY=your_gemini_api_key_here

# ==========================================
# External Signal Ingestion Keys (Optional)
# ==========================================
# GitHub Personal Access Token (Increases rate limit from 60 to 5,000 req/hr)
GITHUB_TOKEN=your_github_personal_access_token_here

# Currents API Key (For real-time commercial news wire)
CURRENTS_API_KEY=your_currents_api_key_here
```

> **Note:** If no external LLM API keys are provided, PrismIQ gracefully defaults to its built-in deterministic heuristic analysis engine, allowing local testing without active API subscriptions.

---

## 🧪 Testing & Quality Assurance

PrismIQ includes an extensive test suite verifying ingestion pipelines, multi-tenant boundaries, and LLM cascades:

```bash
# Run complete test suite (from project root or backend directory)
cd backend
pytest -v

# Run targeted test suites
pytest tests/test_intelligence.py -v
pytest tests/test_workflow.py -v
```

To build and verify the frontend:
```bash
cd frontend-v2
npm run build
```

---

## 📁 Project Directory Structure

```
PrismIQ/
├── backend/
│   ├── src/
│   │   ├── api.py                   # FastAPI REST router and endpoints
│   │   ├── workflow.py              # LangGraph 8-node orchestration graph
│   │   ├── llm_cascade.py           # Multi-provider cascade (Groq + Gemini)
│   │   ├── overview_service.py      # Strategic 6-dimension synthesis & caching
│   │   ├── tenant_intelligence.py   # Multi-tenant state isolation & flat stores
│   │   ├── intelligence_cache.py    # On-demand analysis cache manager
│   │   ├── collectors/              # Data source adapters
│   │   │   ├── news.py              # Currents API & RSS feeds
│   │   │   ├── github.py            # GitHub API repository & release tracker
│   │   │   ├── jobs.py              # ATS career monitor (Greenhouse, Ashby, Lever)
│   │   │   ├── arxiv.py             # arXiv academic research radar
│   │   │   └── pricing.py           # Pricing tier monitor
│   │   └── nodes/                   # LangGraph pipeline node implementations
│   ├── tests/                       # Pytest test suite (570+ assertions)
│   ├── requirements.txt             # Python dependencies
│   └── .env.example                 # Sanitized environment template
│
├── frontend-v2/
│   ├── src/
│   │   ├── app/
│   │   │   ├── page.tsx             # Executive Overview dashboard
│   │   │   ├── brief/page.tsx       # Weekly Intelligence Brief
│   │   │   ├── events/page.tsx      # Canonical Inflection Events Ledger
│   │   │   ├── signals/page.tsx     # Raw Corroborated Signal Telemetry
│   │   │   ├── trends/page.tsx      # Macro Competitive Trends & Trajectories
│   │   │   └── intelligence/[id]/   # On-demand deep competitor intelligence detail
│   │   ├── components/
│   │   │   ├── IntelligenceLoadingOrb.tsx # Animated pipeline flow indicator
│   │   │   ├── IntelligenceNav.tsx        # Top-level workspace & tenant switcher
│   │   │   └── ...                        # Reusable UI cards and playbooks
│   ├── package.json
│   └── tailwind.config.ts
│
├── docs/                            # Architecture specifications & playbooks
└── README.md                        # Documentation entry point
```

---

## 🔒 Security, Privacy & Data Isolation

- **Zero Data Leakage:** All competitor telemetry, company profiles, and analysis dossiers are isolated by tenant identifier.
- **No Secret Hardcoding:** All credentials, keys, and tokens are strictly accessed via environment variables.
- **Air-Gapped Ready:** Deterministic heuristic fallback ensures operational integrity even in offline environments without external internet connectivity.

---

## 📄 License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.
