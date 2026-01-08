-- Migration number: 0003 	 2025-12-26T09:19:48.358Z

CREATE TABLE contents (
    id TEXT PRIMARY KEY,
    website_id TEXT NOT NULL,
    content TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (website_id) REFERENCES websites(id)
);