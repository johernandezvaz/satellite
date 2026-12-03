# FastAPI mínimo para las pruebas de Satellite.
import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI

logger = logging.getLogger("fixture")


@asynccontextmanager
async def lifespan(_app):
    logger.warning("aviso de arranque de prueba")
    yield


app = FastAPI(lifespan=lifespan)


@app.get("/")
def root():
    return {
        "kind": "fastapi-fixture",
        "port": int(os.environ.get("PORT", "0")),
        "unbuffered": os.environ.get("PYTHONUNBUFFERED"),
        "encoding": os.environ.get("PYTHONIOENCODING"),
        "has_session_secret": "SESSION_SECRET" in os.environ,
        "fixture_var": os.environ.get("FIXTURE_VAR"),
    }


@app.get("/boom")
def boom():
    raise ValueError("fallo de prueba ñandú")
