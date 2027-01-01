"""FastAPI application for Campus Gear."""

import asyncio
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from . import (
    auth, cal, campusmap, config, gap, gig, guessr, opportunities, pass_routes,
    portal, profile, pyq, quest, resume, share, sprint, streak, toast, uploads, viva,
)
from .db import migrate
from .http_policy import install


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    if config.is_production():
        config.jwt_secret()
        config.portal_cred_key()
    app.state.reset_limits()
    await asyncio.to_thread(migrate)
    yield


app = FastAPI(title="Campus Gear API", version="1.0.0", lifespan=lifespan)
install(app)

for module in (
    auth, gap, streak, quest, viva, toast, share, cal, campusmap, guessr,
    uploads, portal, opportunities, profile, pass_routes, resume, gig, sprint, pyq,
):
    app.include_router(module.router)


@app.get("/health")
async def health() -> dict[str, str]:
    result = {
        "status": "ok",
        "service": "campusgear-api",
        "runtime": "fastapi",
        "env": "production" if config.is_production() else "dev",
    }
    if commit := os.getenv("RENDER_GIT_COMMIT", "").strip():
        result["commit"] = commit
    return result
