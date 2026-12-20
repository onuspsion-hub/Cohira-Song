#!/usr/bin/env python3
"""
AI Web Browser Native Window
Qt-based browser window for SONG native embedding.
"""

import sys
from pathlib import Path
from typing import Optional

# Qt imports with fallbacks
try:
    from PyQt6.QtWidgets import (
        QApplication, QMainWindow, QWidget, QVBoxLayout, QHBoxLayout,
        QLineEdit, QPushButton, QLabel, QStatusBar, QTextEdit, QSplitter
    )
    from PyQt6.QtWebEngineWidgets import QWebEngineView
    from PyQt6.QtWebEngineCore import QWebEngineSettings
    from PyQt6.QtCore import Qt, QUrl, QTimer, pyqtSignal, pyqtSlot
    from PyQt6.QtGui import QAction, QKeySequence
    QT_VERSION = 6
except ImportError:
    try:
        from PyQt5.QtWidgets import (
            QApplication, QMainWindow, QWidget, QVBoxLayout, QHBoxLayout,
            QLineEdit, QPushButton, QLabel, QStatusBar, QTextEdit, QSplitter,
            QAction
        )
        from PyQt5.QtWebEngineWidgets import QWebEngineView
        from PyQt5.QtWebEngineCore import QWebEngineSettings
        from PyQt5.QtCore import Qt, QUrl, QTimer, pyqtSignal, pyqtSlot
        from PyQt5.QtGui import QKeySequence
        QT_VERSION = 5
    except ImportError:
        QT_VERSION = 0
        QApplication = None
        QMainWindow = None
        QWebEngineView = None


class AIBrowserWindow(QMainWindow if QMainWindow else object):
    """Native browser window for SONG integration."""
    
    # Only define signals if Qt is available
    if QT_VERSION > 0:
        url_changed = pyqtSignal(str)
        page_loaded = pyqtSignal(bool)
    
    def __init__(self, bridge_port: int = 7333):
        if QT_VERSION == 0:
            raise RuntimeError("Qt not available")
        super().__init__()
        self.bridge_port = bridge_port
        self.current_url = ""
        self.is_loading = False
        self._sync_in_progress = False
        
        self._setup_ui()
        self._setup_shortcuts()
        
    def _setup_ui(self):
        """Create the user interface."""
        self.setWindowTitle("AI Web Browser")
        self.setMinimumSize(900, 700)
        
        # Dark theme
        self.setStyleSheet("""
            QMainWindow { background: #1e1e1e; }
            QWidget { background: #1e1e1e; color: #e0e0e0; }
            QPushButton { 
                background: #3d3d3d; border: none; color: #fff; 
                padding: 6px 12px; margin: 4px 2px; border-radius: 4px;
                font-size: 13px; min-width: 32px;
            }
            QPushButton:hover { background: #4d4d4d; }
            QPushButton:disabled { background: #2d2d2d; color: #666; }
            QLineEdit { 
                background: #1d1d1d; border: 1px solid #444; 
                color: #fff; padding: 6px 10px; border-radius: 4px;
                font-size: 13px;
            }
            QLineEdit:focus { border-color: #8ab4f8; }
            QLabel { color: #aaa; font-size: 12px; padding: 0 8px; }
            QTextEdit { 
                background: #1e1e1e; border: 1px solid #333; 
                color: #aaa; font-family: monospace; font-size: 11px;
            }
            QStatusBar { background: #2d2d2d; color: #aaa; }
        """)
        
        central = QWidget()
        self.setCentralWidget(central)
        layout = QVBoxLayout(central)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(0)
        
        # Navigation bar
        nav = QWidget()
        nav.setFixedHeight(44)
        nav_layout = QHBoxLayout(nav)
        nav_layout.setContentsMargins(8, 0, 8, 0)
        nav_layout.setSpacing(4)
        
        self.back_btn = QPushButton("\u2190")
        self.back_btn.setToolTip("Back")
        self.forward_btn = QPushButton("\u2192")
        self.forward_btn.setToolTip("Forward")
        self.refresh_btn = QPushButton("\u21bb")
        self.refresh_btn.setToolTip("Refresh")
        
        self.url_bar = QLineEdit()
        self.url_bar.setPlaceholderText("Enter URL...")
        
        self.ai_label = QLabel("AI: Ready")
        self.ai_label.setStyleSheet("color: #8ab4f8; font-weight: 500;")
        
        nav_layout.addWidget(self.back_btn)
        nav_layout.addWidget(self.forward_btn)
        nav_layout.addWidget(self.refresh_btn)
        nav_layout.addWidget(self.url_bar, 1)
        nav_layout.addWidget(self.ai_label)
        
        layout.addWidget(nav)
        
        # Splitter for web view and info panel
        splitter = QSplitter(Qt.Orientation.Vertical)
        
        # Web view
        self.web_view = QWebEngineView()
        self.web_view.setStyleSheet("background: #fff;")
        settings = self.web_view.settings()
        settings.setAttribute(QWebEngineSettings.WebAttribute.JavascriptEnabled, True)
        settings.setAttribute(QWebEngineSettings.WebAttribute.LocalStorageEnabled, True)
        
        # Info panel for AI activity
        self.info_panel = QTextEdit()
        self.info_panel.setReadOnly(True)
        self.info_panel.setMaximumHeight(100)
        self.info_panel.setPlaceholderText("AI Activity Log...")
        
        splitter.addWidget(self.web_view)
        splitter.addWidget(self.info_panel)
        splitter.setSizes([600, 100])
        
        layout.addWidget(splitter, 1)
        
        # Status bar
        self.status_bar = QStatusBar()
        self.setStatusBar(self.status_bar)
        
        # Connect signals
        self.back_btn.clicked.connect(self.web_view.back)
        self.forward_btn.clicked.connect(self.web_view.forward)
        self.refresh_btn.clicked.connect(self.web_view.reload)
        self.url_bar.returnPressed.connect(self._navigate)
        self.web_view.loadStarted.connect(self._on_load_started)
        self.web_view.loadFinished.connect(self._on_load_finished)
        self.web_view.urlChanged.connect(self._on_url_changed)
        
    def _setup_shortcuts(self):
        """Keyboard shortcuts."""
        shortcuts = [
            ("Ctrl+L", self.url_bar.setFocus),
            ("F5", self.web_view.reload),
            ("Escape", self.web_view.stop),
            ("Alt+Left", self.web_view.back),
            ("Alt+Right", self.web_view.forward),
        ]
        for key, handler in shortcuts:
            action = QAction(self)
            action.setShortcut(QKeySequence(key))
            action.triggered.connect(handler)
            self.addAction(action)
            
    def _navigate(self):
        """Navigate to URL."""
        text = self.url_bar.text().strip()
        if text:
            if not text.startswith(("http://", "https://")):
                text = "https://" + text
            self.web_view.setUrl(QUrl(text))
            
    def _on_load_started(self):
        self.is_loading = True
        self.status_bar.showMessage("Loading...")
        
    def _on_load_finished(self, ok):
        self.is_loading = False
        self.status_bar.showMessage("Ready" if ok else "Failed", 3000)
        
    def _on_url_changed(self, url):
        if not self._sync_in_progress:
            self.url_bar.setText(url.toString())
            
    def sync_content(self, html: str, url: str, title: str):
        """Sync content from Playwright."""
        self._sync_in_progress = True
        self.current_url = url
        self.url_bar.setText(url)
        self.setWindowTitle(f"AI Web Browser - {title}")
        self.web_view.setHtml(html, QUrl(url))
        self._sync_in_progress = False
        
    def log_activity(self, message: str):
        """Log AI activity."""
        from datetime import datetime
        ts = datetime.now().strftime("%H:%M:%S")
        self.info_panel.append(f"{ts} {message}")
        
    def set_ai_status(self, status: str, message: str = ""):
        """Update AI status."""
        self.ai_label.setText(f"AI: {status}")
        if status in ["Working", "Navigating"]:
            self.ai_label.setStyleSheet("color: #fbbc04; font-weight: 500;")
        elif status == "Error":
            self.ai_label.setStyleSheet("color: #f28b82; font-weight: 500;")
        else:
            self.ai_label.setStyleSheet("color: #8ab4f8; font-weight: 500;")
        if message:
            self.status_bar.showMessage(f"AI: {message}", 5000)
            self.log_activity(f"[{status}] {message}")


def create_window(bridge_port: int = 7333) -> Optional[AIBrowserWindow]:
    """Create and show browser window."""
    if QT_VERSION == 0:
        print("Qt WebEngine not available")
        return None
        
    app = QApplication.instance()
    if not app:
        app = QApplication(sys.argv)
        
    window = AIBrowserWindow(bridge_port)
    window.show()
    
    return window


if __name__ == "__main__":
    app = QApplication(sys.argv)
    window = AIBrowserWindow()
    window.sync_content(
        "<h1>Test</h1><p>Native window test</p>",
        "https://example.com",
        "Test Page"
    )
    window.show()
    sys.exit(app.exec())
