/**
 * Welcome to Cloudflare Workers! This is your first worker.
 *
 * - Run "npm run dev" in your terminal to start a development server
 * - Open a browser tab at http://localhost:8787/ to see your worker in action
 * - Run "npm run deploy" to publish your worker
 *
 * Learn more at https://developers.cloudflare.com/workers/
 */

import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

async function getCorsHeaders(request, env) {
  const allowedOrigins = await env.ORIGINS_KV.get('allowed_origins');
  let origins = [];
  if (allowedOrigins) {
    const { origins: KV_origins } = JSON.parse(allowedOrigins);
    origins = KV_origins
  }
  const origin = request.headers.get("Origin");
  
  return {
    'Access-Control-Allow-Origin': origins.includes(origin) ? origin : 'http://localhost:5173',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-API-Key',
    'Access-Control-Allow-Credentials': 'true',
  };
}

export default {
  async fetch(request, env, ctx) {
    // Handle CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: await getCorsHeaders(request, env) });
    }

    const s3Client = new S3Client({
      region: 'us-east-1', // ArvanCloud doesn't require a specific region, but AWS SDK needs one
      endpoint: env.ENDPOINT,
      credentials: {
        accessKeyId: env.ACCESS_KEY,
        secretAccessKey: env.SECRET_KEY,
      },
      forcePathStyle: true, // Required for some S3-compatible services
    });

    let response;

    if (request.method === 'POST' && new URL(request.url).pathname === '/upload') {
      const user = await getUserFromRequest(request, env);
      if (!user) {
        response = new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      } else {
        response = await handleUpload(request, s3Client, env);
      }
    } else if (request.method === 'POST' && new URL(request.url).pathname === '/login') {
      response = await handleLogin(request, env);
    } else if (request.method === 'POST' && new URL(request.url).pathname === '/register') {
      response = await handleRegister(request, env);
    } else if (request.method === 'POST' && new URL(request.url).pathname === '/admin/register') {
      response = await handleAdminRegister(request, env);
    } else if (request.method === 'POST' && new URL(request.url).pathname === '/admin/create-website') {
      response = await handleAdminCreateWebsite(request, env);
    } else if (request.method === 'PUT' && new URL(request.url).pathname === '/admin/update-website') {
      response = await handleAdminUpdateWebsite(request, env);
    } else if (request.method === 'GET' && new URL(request.url).pathname === '/admin/websites') {
      if (!checkAdminKey(request, env)) {
        response = new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      } else {
        response = await handleAdminListWebsites(request, env);
      }
    } else if (request.method === 'GET' && new URL(request.url).pathname === '/admin/origins') {
      if (!checkAdminKey(request, env)) {
        response = new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      } else {
        response = await handleAdminListOrigins(request, env);
      }
    } else if (request.method === 'GET' && new URL(request.url).pathname === '/content') {
      response = await handleGetContent(request, env);
    } else if (request.method === 'GET' && new URL(request.url).pathname === '/my-content') {
      const user = await getUserFromRequest(request, env);
      if (!user) {
        response = new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      } else {
        response = await handleGetMyContent(request, env, user);
      }
    } else if (request.method === 'PUT' && new URL(request.url).pathname === '/content') {
      const user = await getUserFromRequest(request, env);
      if (!user) {
        response = new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      } else {
        response = await handleUpdateContent(request, env, user);
      }
    } else if (request.method === 'POST' && new URL(request.url).pathname === '/admin/set-content') {
      response = await handleAdminSetContent(request, env);
    } else {
      // Default response
      console.info({ message: 'Hello World Worker received a request!' });
      response = new Response('Hello World!');
    }

    // Add CORS headers to the response
    const corsHeaders = await getCorsHeaders(request, env);
    for (const [key, value] of Object.entries(corsHeaders)) {
      response.headers.set(key, value);
    }

    return response;
  }
};

async function getUserFromRequest(request, env) {
  const cookie = request.headers.get('Cookie');
  if (!cookie) return null;
  const token = cookie.split(';').find(c => c.trim().startsWith('auth_token='))?.split('=')[1];
  if (!token) return null;
  return await verifyJWT(token, env.JWT_SECRET);
}

function checkAdminKey(request, env) {
  const apiKey = request.headers.get('X-API-Key');
  return apiKey === env.ADMIN_API_KEY;
}

async function handleUpload(request, s3Client, env) {
  try {
    const formData = await request.formData();
    const file = formData.get('image');

    if (!file || !(file instanceof File)) {
      return new Response('No image file provided', { status: 400 });
    }

    const fileName = `media/${Date.now()}-${file.name}`; // Add timestamp to avoid conflicts

    const uploadParams = {
      Bucket: env.BUCKET,
      Key: fileName,
      Body: await file.arrayBuffer(),
      ContentType: file.type,
      ACL: 'public-read', // Make it publicly accessible, adjust as needed
    };

    const command = new PutObjectCommand(uploadParams);
    await s3Client.send(command);

    const imageUrl = `${env.ENDPOINT}/${env.BUCKET}/${fileName}`;

    return new Response(JSON.stringify({ success: true, url: imageUrl }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Upload error:', error);
    return new Response('Upload failed', { status: 500 });
  }
}

async function handleLogin(request, env) {
  try {
    const { username, password } = await request.json();

    if (!username || !password) {
      return new Response('Username and password required', { status: 400 });
    }

    const passwordHash = await hashPassword(password);

    const user = await env.DB.prepare("SELECT * FROM users WHERE username = ? AND password_hash = ?")
      .bind(username, passwordHash)
      .first();

    if (!user) {
      const response = new Response(JSON.stringify({ error: 'Invalid credentials' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
      const corsHeaders = await getCorsHeaders(request, env);
      for (const [key, value] of Object.entries(corsHeaders)) {
        response.headers.set(key, value);
      }
      return response;
    }

    // Fetch user's website
    const website = await env.DB.prepare("SELECT * FROM websites WHERE user_id = ? LIMIT 1")
      .bind(user.id)
      .first();

    const jwt = await createJWT({ userId: user.id, username: user.username }, env.JWT_SECRET);

    const response = new Response(JSON.stringify({ message: 'Login successful', userId: user.id, website }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
    response.headers.set('Set-Cookie', `auth_token=${jwt}; HttpOnly; Secure; SameSite=None; Max-Age=3600; Path=/`);
    return response;
  } catch (error) {
    console.error('Login error:', error);
    return new Response('Login failed', { status: 500 });
  }
}

async function handleRegister(request, env) {
  try {
    const { username, password } = await request.json();

    if (!username || !password) {
      return new Response('Username and password required', { status: 400 });
    }

    const passwordHash = await hashPassword(password);

    const result = await env.DB.prepare("INSERT INTO users (username, password_hash) VALUES (?, ?)")
      .bind(username, passwordHash)
      .run();

    const userId = result.meta.last_row_id;
    const jwt = await createJWT({ userId, username }, env.JWT_SECRET);

    const response = new Response(JSON.stringify({ message: 'User created successfully', userId }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
    response.headers.set('Set-Cookie', `auth_token=${jwt}; HttpOnly; Secure; SameSite=None; Max-Age=3600; Path=/`);
    return response;
  } catch (error) {
    console.error('Register error:', error);
    if (error.message && error.message.includes('UNIQUE constraint failed')) {
      return new Response('Username already exists', { status: 409 });
    }
    return new Response('Registration failed', { status: 500 });
  }
}

async function handleAdminListWebsites(request, env) {
  try {
    const websites = await env.DB.prepare(`
      SELECT w.id, w.name, w.url, w.created_at, u.username 
      FROM websites w 
      JOIN users u ON w.user_id = u.id
    `).all();

    return new Response(JSON.stringify({ websites: websites.results }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Admin list websites error:', error);
    return new Response('Failed to list websites', { status: 500 });
  }
}

async function handleGetContent(request, env) {
  const url = new URL(request.url).searchParams.get('url');
  const id = new URL(request.url).searchParams.get('id');

  try {
    let content;
    if (id) {
      // Get content by ID
      content = await env.DB.prepare("SELECT content FROM contents WHERE id = ?")
        .bind(id)
        .first();
    } else if (url) {
      // Get content by URL (existing logic)
      const website = await env.DB.prepare("SELECT id FROM websites WHERE url = ?")
        .bind(url)
        .first();

      if (!website) {
        return new Response('Website not found', { status: 404 });
      }

      content = await env.DB.prepare("SELECT content FROM contents WHERE website_id = ? LIMIT 1")
        .bind(website.id)
        .first();
    } else {
      return new Response('url or id parameter required', { status: 400 });
    }

    if (!content) {
      return new Response('Content not found', { status: 404 });
    }

    // Parse the stored JSON content
    const jsonContent = JSON.parse(content.content);
    return new Response(JSON.stringify(jsonContent), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Get content error:', error);
    return new Response('Failed to get content', { status: 500 });
  }
}

async function handleGetMyContent(request, env, user) {
  try {
    // Find user's website
    const website = await env.DB.prepare("SELECT id FROM websites WHERE user_id = ? LIMIT 1")
      .bind(user.userId)
      .first();

    if (!website) {
      return new Response('No website found for user', { status: 404 });
    }

    const content = await env.DB.prepare("SELECT content FROM contents WHERE website_id = ? LIMIT 1")
      .bind(website.id)
      .first();

    if (!content) {
      return new Response('Content not found', { status: 404 });
    }

    // Parse the stored JSON content
    const jsonContent = JSON.parse(content.content);
    return new Response(JSON.stringify(jsonContent), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Get my content error:', error);
    return new Response('Failed to get content', { status: 500 });
  }
}

async function handleUpdateContent(request, env, user) {
  try {
    const { content } = await request.json();

    if (content === undefined) {
      return new Response('content required', { status: 400 });
    }

    const jsonString = JSON.stringify(content);

    // Find user's website
    const website = await env.DB.prepare("SELECT id FROM websites WHERE user_id = ? LIMIT 1")
      .bind(user.userId)
      .first();

    if (!website) {
      return new Response('No website found for user', { status: 404 });
    }

    // Check if content exists for this website
    const existing = await env.DB.prepare("SELECT id FROM contents WHERE website_id = ?")
      .bind(website.id)
      .first();

    if (existing) {
      // Update
      await env.DB.prepare("UPDATE contents SET content = ?, updated_at = CURRENT_TIMESTAMP WHERE website_id = ?")
        .bind(jsonString, website.id)
        .run();
      return new Response(JSON.stringify({ message: 'Content updated successfully', id: existing.id }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    } else {
      // Insert
      const id = crypto.randomUUID();
      await env.DB.prepare("INSERT INTO contents (id, website_id, content) VALUES (?, ?, ?)")
        .bind(id, website.id, jsonString)
        .run();
      return new Response(JSON.stringify({ message: 'Content updated successfully', id }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  } catch (error) {
    console.error('Update content error:', error);
    return new Response('Failed to update content', { status: 500 });
  }
}

async function handleAdminSetContent(request, env) {
  if (!checkAdminKey(request, env)) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
  }

  try {
    const { website_id, content } = await request.json();

    if (!website_id || content === undefined) {
      return new Response('website_id and content required', { status: 400 });
    }

    const jsonString = JSON.stringify(content);

    // Check if content exists for this website
    const existing = await env.DB.prepare("SELECT id FROM contents WHERE website_id = ?")
      .bind(website_id)
      .first();

    if (existing) {
      // Update
      await env.DB.prepare("UPDATE contents SET content = ?, updated_at = CURRENT_TIMESTAMP WHERE website_id = ?")
        .bind(jsonString, website_id)
        .run();
      return new Response(JSON.stringify({ message: 'Content set successfully', id: existing.id }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    } else {
      // Insert
      const id = crypto.randomUUID();
      await env.DB.prepare("INSERT INTO contents (id, website_id, content) VALUES (?, ?, ?)")
        .bind(id, website_id, jsonString)
        .run();
      return new Response(JSON.stringify({ message: 'Content set successfully', id }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  } catch (error) {
    console.error('Admin set content error:', error);
    return new Response('Failed to set content', { status: 500 });
  }
}

async function handleAdminRegister(request, env) {
  if (!checkAdminKey(request, env)) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
  }

  try {
    const { username, password } = await request.json();

    if (!username || !password) {
      return new Response('Username and password required', { status: 400 });
    }

    const passwordHash = await hashPassword(password);

    const result = await env.DB.prepare("INSERT INTO users (username, password_hash) VALUES (?, ?)")
      .bind(username, passwordHash)
      .run();

    const userId = result.meta.last_row_id;
    return new Response(JSON.stringify({ message: 'User created successfully', userId }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Admin register error:', error);
    if (error.message && error.message.includes('UNIQUE constraint failed')) {
      return new Response('Username already exists', { status: 409 });
    }
    return new Response('Registration failed', { status: 500 });
  }
}

async function handleAdminCreateWebsite(request, env) {
  if (!checkAdminKey(request, env)) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
  }

  try {
    const { username, name, url } = await request.json();

    if (!username || !name) {
      return new Response('Username and name required', { status: 400 });
    }

    const user = await env.DB.prepare("SELECT id FROM users WHERE username = ?")
      .bind(username)
      .first();

    if (!user) {
      return new Response('User not found', { status: 404 });
    }

    const id = crypto.randomUUID();

    await env.DB.prepare("INSERT INTO websites (id, user_id, name, url) VALUES (?, ?, ?, ?)")
      .bind(id, user.id, name, url || null)
      .run();

    return new Response(JSON.stringify({ message: 'Website created successfully', id }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Admin create website error:', error);
    return new Response('Failed to create website', { status: 500 });
  }
}

async function handleAdminUpdateWebsite(request, env) {
  if (!checkAdminKey(request, env)) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
  }

  try {
    const { id, name, url } = await request.json();

    if (!id) {
      return new Response('Website id required', { status: 400 });
    }

    const result = await env.DB.prepare("UPDATE websites SET name = ?, url = ? WHERE id = ?")
      .bind(name, url, id)
      .run();

    if (result.meta.changes === 0) {
      return new Response('Website not found', { status: 404 });
    }

    return new Response(JSON.stringify({ message: 'Website updated successfully' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Admin update website error:', error);
    return new Response('Failed to update website', { status: 500 });
  }
}

async function handleAdminListOrigins(request, env) {
  try {
    const allowedOrigins = await env.ORIGINS_KV.get('allowed_origins');
    let origins = [];
    if (allowedOrigins) {
      try {
        origins = JSON.parse(allowedOrigins);
        if (!Array.isArray(origins)) {
          origins = [];
        }
      } catch (e) {
        origins = [];
      }
    }
    return new Response(JSON.stringify({ origins }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Admin list origins error:', error);
    return new Response('Failed to list origins', { status: 500 });
  }
}

async function hashPassword(password) {
  const encoder = new TextEncoder();
  const data = encoder.encode(password);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

async function createJWT(payload, secret) {
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + 3600; // 1 hour
  const header = { alg: 'HS256', typ: 'JWT' };
  const encodedHeader = btoa(JSON.stringify(header)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const encodedPayload = btoa(JSON.stringify({ ...payload, iat, exp })).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const data = encodedHeader + '.' + encodedPayload;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  const encodedSignature = btoa(String.fromCharCode(...new Uint8Array(signature))).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return data + '.' + encodedSignature;
}

async function verifyJWT(token, secret) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    const data = parts[0] + '.' + parts[1];
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const signature = Uint8Array.from(atob(parts[2].replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    const valid = await crypto.subtle.verify('HMAC', key, signature, new TextEncoder().encode(data));
    if (!valid || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}