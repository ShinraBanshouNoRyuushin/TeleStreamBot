#!/usr/bin/env python3
"""Offscreen PyQt6 QtWebEngineView screenshot capturer for TeleStream Bot Control Room Upload Queue."""
import os
import sys

os.environ["QT_QPA_PLATFORM"] = "offscreen"
os.environ["QTWEBENGINE_DISABLE_SANDBOX"] = "1"

from PyQt6.QtCore import QTimer, QUrl
from PyQt6.QtWebEngineWidgets import QWebEngineView
from PyQt6.QtWidgets import QApplication


def main():
    port = int(sys.argv[1])
    out_png = sys.argv[2]

    app = QApplication(sys.argv)
    view = QWebEngineView()
    view.resize(1280, 820)
    view.show()

    def on_loaded(_ok):
        js_open = (
            "(() => {"
            "  const nav = document.querySelector('[data-page=\"channel\"], .nav-item[data-tab=\"channel\"]');"
            "  if (nav) nav.click();"
            "  setTimeout(() => {"
            "    const hud = document.getElementById('tsb-up-hud-title') || document.querySelector('.tsb-up-hud, #tsb-up-hud, #tsb-up-hud-cap');"
            "    if (hud) hud.click();"
            "  }, 450);"
            "})();"
        )
        view.page().runJavaScript(js_open)

        def snap():
            view.grab().save(out_png)
            app.quit()

        QTimer.singleShot(1400, snap)

    view.loadFinished.connect(on_loaded)
    view.load(QUrl(f"http://127.0.0.1:{port}/ui"))
    QTimer.singleShot(9000, app.quit)
    app.exec()


if __name__ == "__main__":
    main()
