# Flask mínimo (con factory) para las pruebas de Satellite.
import os

from flask import Flask, jsonify


def create_app():
    app = Flask(__name__)

    @app.get("/")
    def root():
        return jsonify(
            kind="flask-fixture",
            port=int(os.environ.get("PORT", "0")),
            unbuffered=os.environ.get("PYTHONUNBUFFERED"),
            has_session_secret="SESSION_SECRET" in os.environ,
        )

    @app.get("/boom")
    def boom():
        raise RuntimeError("fallo de prueba en flask")

    return app
