const { neon } = require('@neondatabase/serverless');
const { verifySessionToken } = require('./_authHelper');

function getSql() {
  const connString = process.env.POSTGRES_URL || process.env.DATABASE_URL;
  if (!connString) {
    throw new Error("Missing POSTGRES_URL environment variable");
  }
  return neon(connString);
}

async function verifyAdminAuth(req, sql) {
  const token = req.headers['x-admin-token'] || req.headers['x-admin-key'] || req.query.adminKey || (req.body && req.body.adminToken);
  if (!token) return false;

  const rows = await sql`SELECT password_hash, session_token FROM admin_auth WHERE id = 1 LIMIT 1`;
  if (rows.length === 0) return false;
  return verifySessionToken(token, rows[0]);
}

module.exports = async (req, res) => {
  // CORS & No-Cache Headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-admin-key, x-admin-token');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  let sql;
  try {
    sql = getSql();
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }

  const method = req.method;

  try {
    // 1. GET REQUEST
    if (method === 'GET') {
      const code = req.query.code;

      // Public tracking search by code
      if (code) {
        const cleanNorm = String(code).trim().toLowerCase().replace(/[\s-]+/g, '');
        if (!cleanNorm) {
          return res.status(400).json({ error: "İzləmə kodu daxil edin" });
        }
        const isNumericOnly = /^\d+$/.test(cleanNorm);
        const pdNorm = 'pd' + cleanNorm;

        const rows = await sql`
          SELECT id, mehsul, musteri, 
                 izleme_kodu AS "izlemeKodu", 
                 status, tarix::text, qeyd,
                 stage_dates AS "stageDates"
          FROM orders
          WHERE REGEXP_REPLACE(LOWER(TRIM(izleme_kodu)), '[[:space:]-]+', '', 'g') = ${cleanNorm}
             OR REGEXP_REPLACE(LOWER(TRIM(COALESCE(baglama_nomre, ''))), '[[:space:]-]+', '', 'g') = ${cleanNorm}
             OR REGEXP_REPLACE(LOWER(TRIM(COALESCE(xarici_izleme, ''))), '[[:space:]-]+', '', 'g') = ${cleanNorm}
             OR REGEXP_REPLACE(LOWER(TRIM(COALESCE(xarici_baglama, ''))), '[[:space:]-]+', '', 'g') = ${cleanNorm}
             OR (${isNumericOnly} AND REGEXP_REPLACE(LOWER(TRIM(izleme_kodu)), '[[:space:]-]+', '', 'g') = ${pdNorm})
          LIMIT 1
        `;

        if (rows.length === 0) {
          return res.status(404).json({ error: "Sifariş tapılmadı" });
        }
        return res.status(200).json(rows[0]);
      }

      // Admin list of all orders (requires auth)
      const isAuthed = await verifyAdminAuth(req, sql);
      if (!isAuthed) {
        return res.status(401).json({ error: "İcazə verilmədi (Unauthorized)" });
      }

      const rows = await sql`
        SELECT id, mehsul, musteri, telefon, 
               baglama_nomre AS "baglamaNomre", 
               izleme_kodu AS "izlemeKodu", 
               xarici_baglama AS "xariciBaglama",
               xarici_izleme AS "xariciIzleme",
               maya_cny AS "mayaCny",
               maya_azn AS "mayaAzn",
               kargo, satis, status, tarix::text, qeyd,
               stage_dates AS "stageDates"
        FROM orders
        ORDER BY id DESC
      `;
      return res.status(200).json(rows);
    }

    // 2. POST REQUEST (CREATE / UPDATE ORDER)
    if (method === 'POST') {
      const isAuthed = await verifyAdminAuth(req, sql);
      if (!isAuthed) {
        return res.status(401).json({ error: "İcazə verilmədi (Unauthorized)" });
      }

      const body = !req.body ? {} : typeof req.body === 'string' ? JSON.parse(req.body) : req.body;

      // Bulk update handling
      if (body.bulk && Array.isArray(body.orders)) {
        for (const item of body.orders) {
          const { id, status, stageDates } = item;
          if (id && status) {
            const stageDatesJson = stageDates ? JSON.stringify(stageDates) : '{}';
            await sql`
              UPDATE orders 
              SET status = ${status}, stage_dates = ${stageDatesJson}::jsonb
              WHERE id = ${id.toString()}
            `;
          }
        }
        return res.status(200).json({ success: true, count: body.orders.length });
      }

      const {
        id, mehsul, musteri, telefon, baglamaNomre, izlemeKodu,
        xariciBaglama, xariciIzleme,
        mayaCny, mayaAzn, kargo, satis, status, tarix, qeyd, stageDates
      } = body;

      if (!mehsul || !izlemeKodu) {
        return res.status(400).json({ error: "Məhsul adı və izləmə kodu vacibdir" });
      }

      const toNum = (v) => {
        const n = parseFloat(String(v ?? '').replace(',', '.'));
        return Number.isFinite(n) ? n : 0;
      };
      const orderId = id ? BigInt(id) : BigInt(Date.now());
      const orderDate = tarix || new Date().toISOString().split('T')[0];
      const stageDatesJson = stageDates ? JSON.stringify(stageDates) : '{}';

      await sql`
        INSERT INTO orders (
          id, mehsul, musteri, telefon, baglama_nomre, izleme_kodu,
          xarici_baglama, xarici_izleme,
          maya_cny, maya_azn, kargo, satis, status, tarix, qeyd, stage_dates
        )
        VALUES (
          ${orderId.toString()}, ${mehsul}, ${musteri || ''}, ${telefon || ''}, 
          ${baglamaNomre || ''}, ${String(izlemeKodu).trim()}, 
          ${xariciBaglama || ''}, ${xariciIzleme || ''},
          ${toNum(mayaCny)}, ${toNum(mayaAzn)}, ${toNum(kargo)}, 
          ${toNum(satis)}, ${status || 'sifaris verilib'}, 
          ${orderDate}, ${qeyd || ''}, ${stageDatesJson}::jsonb
        )
        ON CONFLICT (id) DO UPDATE SET
          mehsul = EXCLUDED.mehsul,
          musteri = EXCLUDED.musteri,
          telefon = EXCLUDED.telefon,
          baglama_nomre = EXCLUDED.baglama_nomre,
          izleme_kodu = EXCLUDED.izleme_kodu,
          xarici_baglama = EXCLUDED.xarici_baglama,
          xarici_izleme = EXCLUDED.xarici_izleme,
          maya_cny = EXCLUDED.maya_cny,
          maya_azn = EXCLUDED.maya_azn,
          kargo = EXCLUDED.kargo,
          satis = EXCLUDED.satis,
          status = EXCLUDED.status,
          tarix = EXCLUDED.tarix,
          qeyd = EXCLUDED.qeyd,
          stage_dates = EXCLUDED.stage_dates
      `;

      return res.status(200).json({ success: true, id: orderId.toString() });
    }

    // 3. DELETE REQUEST (DELETE ORDER)
    if (method === 'DELETE') {
      const isAuthed = await verifyAdminAuth(req, sql);
      if (!isAuthed) {
        return res.status(401).json({ error: "İcazə verilmədi (Unauthorized)" });
      }

      const orderId = req.query.id;
      if (!orderId) {
        return res.status(400).json({ error: "Order ID tələb olunur" });
      }

      await sql`DELETE FROM orders WHERE id = ${String(orderId)}`;
      return res.status(200).json({ success: true });
    }

    return res.status(405).json({ error: "Method not allowed" });
  } catch (err) {
    console.error("API Error:", err);
    const msg = String(err && err.message ? err.message : err);
    if (msg.includes('orders_izleme_kodu_key')) {
      return res.status(409).json({ error: "Bu izləmə kodu artıq başqa sifarişdə istifadə olunub! Başqa kod yazın." });
    }
    return res.status(500).json({ error: msg });
  }
};
