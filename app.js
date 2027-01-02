// Travel Planner core logic (shared by index.html and test.js)
// NOTE: Publicly hosted on GitHub Pages — keep zero personal/private booking data here.
(function (root) {
  'use strict';

  var STORAGE_KEY = 'sam_travel_planner_v2';
  var LEGACY_STORAGE_KEY = 'sam_travel_planner_v1';
  var SB_CONFIG_KEY = 'travel_sb_config_v1';
  var TAGS = ['Sight', 'Food', 'Transport', 'Hotel', 'Rest', 'Shopping', 'Tip'];

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function slugify(str) {
    var s = String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return s;
  }

  function makeId() {
    return 'trip_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function makeGoogleMapsUrl(query) {
    var q = String(query || '').trim();
    if (!q) return '';
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
  }

  function safeHttpUrl(url) {
    var s = String(url || '').trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    return '';
  }

  function buildShareUrl(baseUrl, slug) {
    var cleanSlug = slugify(slug);
    if (!cleanSlug) return '';
    var base = String(baseUrl || '').split('?')[0].split('#')[0];
    return base + '?trip=' + encodeURIComponent(cleanSlug);
  }

  function validCoord(lat, lng) {
    return (
      typeof lat === 'number' && typeof lng === 'number' &&
      isFinite(lat) && isFinite(lng) &&
      lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180
    );
  }

  // Extracts lat/lng if pasted from a Google Maps URL (@lat,lng or q=lat,lng)
  function parseLatLngFromMapUrl(url) {
    var s = String(url || '');
    var m = s.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/) ||
            s.match(/[?&](?:q|query|ll)=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
    if (!m) return null;
    var lat = parseFloat(m[1]);
    var lng = parseFloat(m[2]);
    return validCoord(lat, lng) ? { lat: lat, lng: lng } : null;
  }

  // Summarizes a trip's pinned coordinates for the owner-only World Map view
  function getTripMapSummary(trip) {
    var coords = [];
    (trip.days || []).forEach(function (d) {
      (d.items || []).forEach(function (it) {
        if (validCoord(it.lat, it.lng)) {
          coords.push([it.lat, it.lng]);
        }
      });
    });
    if (!coords.length) return { count: 0, center: null, coords: [] };
    var latSum = 0;
    var lngSum = 0;
    coords.forEach(function (c) { latSum += c[0]; lngSum += c[1]; });
    return {
      count: coords.length,
      center: [latSum / coords.length, lngSum / coords.length],
      coords: coords
    };
  }

  function haversineKm(lat1, lng1, lat2, lng2) {
    var R = 6371;
    var toRad = Math.PI / 180;
    var dLat = (lat2 - lat1) * toRad;
    var dLng = (lng2 - lng1) * toRad;
    var a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function formatDuration(mins) {
    var m = Math.max(1, Math.round(mins));
    if (m < 60) return m + ' min';
    var h = Math.floor(m / 60);
    var rem = m % 60;
    return rem ? (h + 'h ' + rem + 'm') : (h + 'h');
  }

  // shortcut: haversine-based speed heuristic; swap to OSRM/Google Distance Matrix if live traffic ETA is needed
  function estimateLeg(lat1, lng1, lat2, lng2) {
    if (!validCoord(lat1, lng1) || !validCoord(lat2, lng2)) return null;
    var straightKm = haversineKm(lat1, lng1, lat2, lng2);
    if (straightKm < 0.08) {
      return { mode: 'same', icon: '📍', km: 0, mins: 0, label: 'Same area' };
    }
    if (straightKm >= 350) {
      // Flight estimate: ~750 km/h cruise + 45 min takeoff/landing
      var flightMins = (straightKm / 750) * 60 + 45;
      return {
        mode: 'flight',
        icon: '✈',
        km: Math.round(straightKm),
        mins: Math.round(flightMins),
        label: 'Flight ~' + formatDuration(flightMins) + ', ' + Math.round(straightKm).toLocaleString() + ' km'
      };
    }
    if (straightKm <= 1.0) {
      // Senior-friendly walking pace (~3.8 km/h with 1.25x street factor)
      var walkKm = straightKm * 1.25;
      var walkMins = Math.max(2, (walkKm / 3.8) * 60);
      return {
        mode: 'walk',
        icon: 'Walk',
        km: Math.round(walkKm * 10) / 10,
        mins: Math.round(walkMins),
        label: 'Walk ~' + formatDuration(walkMins) + ', ' + (Math.round(walkKm * 10) / 10) + ' km'
      };
    }
    if (straightKm <= 25) {
      // City driving/van (~26 km/h avg with 1.3x urban road factor)
      var cityKm = straightKm * 1.3;
      var cityMins = Math.max(6, (cityKm / 26) * 60);
      return {
        mode: 'drive',
        icon: 'Drive',
        km: Math.round(cityKm * 10) / 10,
        mins: Math.round(cityMins),
        label: 'Drive ~' + formatDuration(cityMins) + ', ' + (Math.round(cityKm * 10) / 10) + ' km'
      };
    }
    // Intercity highway van (~62 km/h avg with 1.25x highway factor)
    var hwyKm = straightKm * 1.25;
    var hwyMins = (hwyKm / 62) * 60;
    return {
      mode: 'van',
      icon: 'Drive',
      km: Math.round(hwyKm),
      mins: Math.round(hwyMins),
      label: 'Drive ~' + formatDuration(hwyMins) + ', ' + Math.round(hwyKm) + ' km'
    };
  }

  // Parses free OSRM driving route response into Leaflet [lat, lng] path + per-leg durations
  function parseOsrmRoute(data) {
    if (!data || data.code !== 'Ok' || !Array.isArray(data.routes) || !data.routes[0]) return null;
    var r = data.routes[0];
    var coords = (r.geometry && Array.isArray(r.geometry.coordinates))
      ? r.geometry.coordinates.map(function (c) { return [c[1], c[0]]; })
      : [];
    var legs = Array.isArray(r.legs)
      ? r.legs.map(function (leg) {
          var km = Math.round((leg.distance || 0) / 100) / 10;
          var mins = Math.max(1, Math.round((leg.duration || 0) / 60));
          var isWalk = (leg.distance || 0) <= 1200;
          var walkMins = isWalk ? Math.max(2, Math.round(((leg.distance || 0) / 1000 / 3.8) * 60)) : mins;
          return {
            km: km,
            mins: isWalk ? walkMins : mins,
            label: isWalk
              ? ('Walk ' + formatDuration(walkMins) + ', ' + km + ' km')
              : ('Drive ' + formatDuration(mins) + ', ' + km + ' km')
          };
        })
      : [];
    return {
      coords: coords,
      legs: legs,
      totalKm: Math.round((r.distance || 0) / 100) / 10,
      totalMins: Math.max(1, Math.round((r.duration || 0) / 60))
    };
  }
  // Builds a multi-stop Google Maps Directions URL for a day's stops
  function buildGoogleMapsRouteUrl(items) {
    var pts = [];
    (items || []).forEach(function (it) {
      if (validCoord(it.lat, it.lng)) {
        pts.push(it.lat + ',' + it.lng);
      } else if (it.title && String(it.title).trim()) {
        pts.push(String(it.title).trim());
      }
    });
    if (pts.length < 2) return '';
    // Google Maps web directions supports origin + destination + up to 9 waypoints
    var limited = pts.slice(0, 11);
    var url = 'https://www.google.com/maps/dir/?api=1' +
      '&origin=' + encodeURIComponent(limited[0]) +
      '&destination=' + encodeURIComponent(limited[limited.length - 1]);
    if (limited.length > 2) {
      url += '&waypoints=' + encodeURIComponent(limited.slice(1, -1).join('|'));
    }
    return url;
  }

  var DEFAULT_TRIP = {
    shareSlug: 'sample-trip',
    title: 'Sample Trip Itinerary',
    dates: 'Day 1 – Day 2',
    group: 'Travelers',
    logistics: 'Flight & hotel summary (visible to friends/clients)',
    privateNotes: 'Private notes (owner only — never shown or published to client links).',
    reminders: [
      'Carry passports and travel essentials'
    ],
    days: [
      {
        title: 'Day 1: Arrival',
        note: 'Easy arrival pace.',
        privateNote: 'Private day note (owner only).',
        items: [
          {
            time: '10:00 AM',
            tag: 'Sight',
            title: 'First Stop',
            note: 'Add food, transport, or accessibility tips here.',
            mapUrl: makeGoogleMapsUrl('Guangzhou China')
          }
        ]
      }
    ]
  };

  var DEFAULT_ORIGIN = { name: 'Kuala Lumpur (KUL)', lat: 2.7456, lng: 101.7072 };

  function cleanOrigin(o) {
    if (!o || typeof o !== 'object') return null;
    var lat = typeof o.lat === 'number' ? o.lat : parseFloat(o.lat);
    var lng = typeof o.lng === 'number' ? o.lng : parseFloat(o.lng);
    if (!validCoord(lat, lng)) return null;
    return { name: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : 'Home / Origin', lat: lat, lng: lng };
  }

  function createBlankTrip(title) {
    var t = title || 'New Trip';
    return {
      id: makeId(),
      shareSlug: slugify(t) || ('trip-' + Date.now().toString(36)),
      origin: clone(DEFAULT_ORIGIN),
      title: t,
      dates: '',
      group: '',
      logistics: '',
      privateNotes: '',
      reminders: [''],
      days: [{ title: 'Day 1', note: '', privateNote: '', items: [{ time: '9:00 AM', tag: 'Sight', title: '', note: '', mapUrl: '' }] }]
    };
  }

  function createDefaultStore() {
    var first = clone(DEFAULT_TRIP);
    first.id = makeId();
    return { activeId: first.id, trips: [first] };
  }

  function validateTrip(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, error: 'File must contain a trip object.' };
    }
    if (typeof data.title !== 'string' || !Array.isArray(data.days)) {
      return { ok: false, error: 'Missing required "title" or "days" list.' };
    }
    var slug = typeof data.shareSlug === 'string' && slugify(data.shareSlug)
      ? slugify(data.shareSlug)
      : (slugify(data.title) || ('trip-' + Date.now().toString(36)));
    var cleaned = {
      id: typeof data.id === 'string' && data.id.trim() ? data.id : makeId(),
      shareSlug: slug,
      origin: cleanOrigin(data.origin) || clone(DEFAULT_ORIGIN),
      title: data.title,
      dates: typeof data.dates === 'string' ? data.dates : '',
      group: typeof data.group === 'string' ? data.group : '',
      logistics: typeof data.logistics === 'string' ? data.logistics : '',
      privateNotes: typeof data.privateNotes === 'string' ? data.privateNotes : '',
      reminders: Array.isArray(data.reminders)
        ? data.reminders.map(function (r) { return String(r || ''); })
        : [],
      days: data.days.map(function (d, idx) {
        var day = d && typeof d === 'object' ? d : {};
        return {
          title: typeof day.title === 'string' ? day.title : 'Day ' + (idx + 1),
          note: typeof day.note === 'string' ? day.note : '',
          privateNote: typeof day.privateNote === 'string' ? day.privateNote : '',
          items: Array.isArray(day.items)
            ? day.items.map(function (it) {
                var item = it && typeof it === 'object' ? it : {};
                var lat = typeof item.lat === 'number' ? item.lat : parseFloat(item.lat);
                var lng = typeof item.lng === 'number' ? item.lng : parseFloat(item.lng);
                var cleanItem = {
                  time: typeof item.time === 'string' ? item.time : '',
                  tag: TAGS.indexOf(item.tag) >= 0 ? item.tag : 'Sight',
                  title: typeof item.title === 'string' ? item.title : '',
                  note: typeof item.note === 'string' ? item.note : '',
                  mapUrl: typeof item.mapUrl === 'string' ? item.mapUrl : ''
                };
                if (validCoord(lat, lng)) {
                  cleanItem.lat = lat;
                  cleanItem.lng = lng;
                }
                return cleanItem;
              })
            : []
        };
      })
    };
    return { ok: true, trip: cleaned };
  }

  // Validates a multi-trip store JSON ({ trips: [...] }) OR wraps a single-trip JSON.
  function validateStore(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, error: 'Invalid trip backup file.' };
    }
    if (Array.isArray(data.trips)) {
      var trips = [];
      var seen = {};
      for (var i = 0; i < data.trips.length; i++) {
        var check = validateTrip(data.trips[i]);
        if (!check.ok) return { ok: false, error: 'Trip #' + (i + 1) + ': ' + check.error };
        if (seen[check.trip.id]) check.trip.id = makeId();
        seen[check.trip.id] = true;
        trips.push(check.trip);
      }
      if (!trips.length) trips.push(createBlankTrip('New Trip'));
      var activeId = typeof data.activeId === 'string' && seen[data.activeId] ? data.activeId : trips[0].id;
      return { ok: true, kind: 'store', store: { activeId: activeId, trips: trips } };
    }
    var single = validateTrip(data);
    if (single.ok) {
      return { ok: true, kind: 'trip', trip: single.trip };
    }
    return { ok: false, error: single.error };
  }

  function getActiveTrip(store) {
    for (var i = 0; i < store.trips.length; i++) {
      if (store.trips[i].id === store.activeId) return store.trips[i];
    }
    store.activeId = store.trips[0].id;
    return store.trips[0];
  }

  function duplicateTrip(trip) {
    var copy = clone(trip);
    copy.id = makeId();
    copy.title = (trip.title || 'Trip') + ' (Copy)';
    copy.shareSlug = (slugify(trip.shareSlug || trip.title) || 'trip') + '-copy';
    return copy;
  }

  function deleteTripFromStore(store, id) {
    var remaining = store.trips.filter(function (t) { return t.id !== id; });
    if (!remaining.length) remaining.push(createBlankTrip('New Trip'));
    store.trips = remaining;
    if (store.activeId === id || !remaining.some(function (t) { return t.id === store.activeId; })) {
      store.activeId = remaining[0].id;
    }
    return store;
  }

  // Strips all owner-only fields so shared/exported client data NEVER contains private info.
  function sanitizeForClient(trip) {
    return {
      title: trip.title || 'Travel Itinerary',
      dates: trip.dates || '',
      group: trip.group || '',
      logistics: trip.logistics || '',
      reminders: (trip.reminders || []).filter(function (r) { return String(r).trim() !== ''; }),
      days: (trip.days || []).map(function (d) {
        return {
          title: d.title || '',
          note: d.note || '',
          items: (d.items || []).map(function (it) {
            return {
              time: it.time || '',
              tag: it.tag || 'Sight',
              title: it.title || '',
              note: it.note || '',
              mapUrl: safeHttpUrl(it.mapUrl)
            };
          })
        };
      })
    };
  }

  function renderReadOnlyBody(trip) {
    var pub = sanitizeForClient(trip);
    var html = [];

    html.push('<header class="ro-masthead">');
    html.push('<h1>' + esc(pub.title) + '</h1>');
    if (pub.dates || pub.group) {
      html.push('<dl class="ro-facts">');
      if (pub.dates) html.push('<div><dt>Dates</dt><dd>' + esc(pub.dates) + '</dd></div>');
      if (pub.group) html.push('<div><dt>Travelers</dt><dd>' + esc(pub.group) + '</dd></div>');
      html.push('</dl>');
    }
    if (pub.logistics) {
      html.push('<div class="ro-logistics"><span class="ro-logistics-label">Flights &amp; hotels</span><p>' + esc(pub.logistics) + '</p></div>');
    }
    html.push('</header>');

    if (pub.reminders.length) {
      html.push('<section class="ro-section ro-reminders">');
      html.push('<h2>Before you go</h2><ul>');
      pub.reminders.forEach(function (r) {
        html.push('<li>' + esc(r) + '</li>');
      });
      html.push('</ul></section>');
    }

    pub.days.forEach(function (day, idx) {
      html.push('<section class="ro-section ro-day">');
      html.push('<div class="ro-day-head"><span class="ro-day-index">' + String(idx + 1).padStart(2, '0') + '</span><div><h2>' + esc(day.title) + '</h2>');
      if (day.note) html.push('<p class="ro-day-note">' + esc(day.note) + '</p>');
      html.push('</div></div>');
      if (day.items.length) {
        html.push('<ol class="ro-timeline">');
        day.items.forEach(function (it) {
          var tagClass = 'tag-' + String(it.tag || 'Sight').toLowerCase();
          var mapLink = it.mapUrl
            ? '<a class="map-link" href="' + esc(it.mapUrl) + '" target="_blank" rel="noopener noreferrer">📍 Google Maps</a>'
            : '';
          html.push('<li class="ro-stop">');
          html.push('<div class="ro-time">' + esc(it.time) + '</div>');
          html.push('<div class="ro-stop-body">');
          html.push(
            '<div class="ro-stop-head">' +
              '<span class="ro-stop-title">' + esc(it.title) + '</span>' +
              '<span class="tag ' + tagClass + '">' + esc(it.tag) + '</span>' +
              mapLink +
            '</div>'
          );
          if (it.note) html.push('<p class="ro-stop-note">' + esc(it.note) + '</p>');
          html.push('</div></li>');
        });
        html.push('</ol>');
      }
      html.push('</section>');
    });

    return html.join('\n');
  }

  // Builds a standalone read-only HTML file for offline sharing.
  function exportReadOnlyHtml(trip) {
    var pub = sanitizeForClient(trip);
    var body = renderReadOnlyBody(pub);
    var safeTitle = esc(pub.title);

    return (
      '<!DOCTYPE html>\n' +
      '<html lang="en">\n' +
      '<head>\n' +
      '<meta charset="UTF-8">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1.0">\n' +
      '<meta name="robots" content="noindex, nofollow">\n' +
      '<title>' + safeTitle + ' — Itinerary</title>\n' +
      '<link rel="preconnect" href="https://fonts.googleapis.com">\n' +
      '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n' +
      '<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">\n' +
      '<style>\n' +
      ':root{--paper:#fff;--mist:#f3f5f7;--ink:#0f172a;--slate:#475569;--line:#e2e8f0;--blue:#1d4ed8;--blue-soft:#eff6ff;--fs:16px}\n' +
      '*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:var(--fs)/1.65 "Plus Jakarta Sans",-apple-system,BlinkMacSystemFont,sans-serif;font-variant-numeric:tabular-nums}\n' +
      'body.large-text{--fs:19.5px}\n' +
      '.wrap{max-width:740px;margin:0 auto;padding:24px 20px 64px}\n' +
      '.bar{display:flex;justify-content:space-between;align-items:center;gap:12px;padding-bottom:18px;margin-bottom:28px;border-bottom:1px solid var(--line);flex-wrap:wrap}\n' +
      '.badge{font-size:13px;font-weight:600;color:var(--slate)}\n' +
      '.bar-actions{display:flex;gap:8px}\n' +
      'button{font:13.5px/1 inherit;font-weight:600;padding:9px 14px;border-radius:8px;border:1px solid var(--line);background:#fff;color:var(--ink);cursor:pointer}\n' +
      'button:hover{background:var(--mist)}\n' +
      '.ro-masthead{margin-bottom:36px}\n' +
      '.ro-masthead h1{margin:0 0 18px;font:600 clamp(1.9rem,4vw,2.6rem)/1.12 "Fraunces",Georgia,serif;letter-spacing:-0.02em;color:var(--ink)}\n' +
      '.ro-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px 28px;margin:0 0 18px;padding:16px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}\n' +
      '.ro-facts dt{font-size:12.5px;font-weight:600;color:var(--slate);margin:0 0 3px}\n' +
      '.ro-facts dd{margin:0;font-weight:600;color:var(--ink)}\n' +
      '.ro-logistics{background:var(--mist);border-radius:10px;padding:14px 16px}\n' +
      '.ro-logistics-label{display:block;font-size:12.5px;font-weight:700;color:var(--slate);margin-bottom:4px}\n' +
      '.ro-logistics p{margin:0;color:var(--ink);font-size:.95em}\n' +
      '.ro-section{margin-bottom:36px;padding-top:26px;border-top:1px solid var(--line)}\n' +
      '.ro-reminders h2{margin:0 0 12px;font:600 1.3em/1.25 "Fraunces",Georgia,serif}\n' +
      '.ro-reminders ul{margin:0;padding-left:20px;color:#334155}.ro-reminders li{margin:8px 0}\n' +
      '.ro-day-head{display:grid;grid-template-columns:44px 1fr;gap:14px;align-items:baseline;margin-bottom:20px}\n' +
      '.ro-day-index{font:600 1.35em/1 "Fraunces",Georgia,serif;color:var(--blue)}\n' +
      '.ro-day-head h2{margin:0;font:600 1.35em/1.25 "Fraunces",Georgia,serif;letter-spacing:-0.015em}\n' +
      '.ro-day-note{margin:6px 0 0;color:var(--slate);font-size:.95em}\n' +
      '.ro-timeline{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}\n' +
      '.ro-stop{display:grid;grid-template-columns:120px 1fr;gap:18px;padding:14px 0;border-top:1px solid #f1f5f9}\n' +
      '.ro-stop:first-child{border-top:none;padding-top:0}\n' +
      '.ro-time{font-weight:600;color:var(--slate);font-size:.9em;padding-top:2px}\n' +
      '.ro-stop-head{display:flex;align-items:baseline;gap:8px 10px;flex-wrap:wrap}\n' +
      '.ro-stop-title{font-weight:700;font-size:1.03em;color:var(--ink)}\n' +
      '.ro-stop-note{margin:5px 0 0;color:#334155;font-size:.95em;max-width:65ch}\n' +
      '.tag{font-size:12px;font-weight:600;padding:2px 8px;border-radius:6px;background:var(--mist);color:var(--slate)}\n' +
      '.tag-food{background:#fef3c7;color:#92400e}.tag-sight{background:#e0f2fe;color:#0369a1}\n' +
      '.tag-transport{background:#ede9fe;color:#6d28d9}.tag-hotel{background:#ffedd5;color:#9a3412}\n' +
      '.tag-rest{background:#dcfce7;color:#15803d}.tag-shopping{background:#fce7f3;color:#be185d}\n' +
      '.map-link{display:inline-flex;align-items:center;gap:4px;font-size:12.5px;font-weight:600;color:var(--blue);background:var(--blue-soft);padding:3px 10px;border-radius:6px;text-decoration:none}\n' +
      '.map-link:hover{background:#dbeafe;text-decoration:underline}\n' +
      '@media(max-width:580px){.ro-day-head{grid-template-columns:1fr;gap:4px}.ro-stop{grid-template-columns:1fr;gap:4px}}\n' +
      '@media print{body{padding:0}.bar{display:none}.ro-section{break-inside:avoid}}\n' +
      '</style>\n' +
      '</head>\n' +
      '<body>\n' +
      '<div class="wrap">\n' +
      '<div class="bar">\n' +
      '  <span class="badge">Read-Only Itinerary</span>\n' +
      '  <div class="bar-actions">\n' +
      '    <button type="button" onclick="document.body.classList.toggle(\'large-text\')">A / A+ Text size</button>\n' +
      '    <button type="button" onclick="window.print()">Print / PDF</button>\n' +
      '  </div>\n' +
      '</div>\n' +
      body + '\n' +
      '</div>\n' +
      '</body>\n' +
      '</html>\n'
    );
  }

  root.TravelApp = {
    STORAGE_KEY: STORAGE_KEY,
    LEGACY_STORAGE_KEY: LEGACY_STORAGE_KEY,
    SB_CONFIG_KEY: SB_CONFIG_KEY,
    TAGS: TAGS,
    DEFAULT_TRIP: DEFAULT_TRIP,
    DEFAULT_ORIGIN: DEFAULT_ORIGIN,
    esc: esc,
    clone: clone,
    slugify: slugify,
    makeId: makeId,
    makeGoogleMapsUrl: makeGoogleMapsUrl,
    safeHttpUrl: safeHttpUrl,
    buildShareUrl: buildShareUrl,
    validCoord: validCoord,
    parseLatLngFromMapUrl: parseLatLngFromMapUrl,
    getTripMapSummary: getTripMapSummary,
    haversineKm: haversineKm,
    formatDuration: formatDuration,
    estimateLeg: estimateLeg,
    parseOsrmRoute: parseOsrmRoute,
    buildGoogleMapsRouteUrl: buildGoogleMapsRouteUrl,
    createBlankTrip: createBlankTrip,
    createDefaultStore: createDefaultStore,
    validateTrip: validateTrip,
    validateStore: validateStore,
    getActiveTrip: getActiveTrip,
    duplicateTrip: duplicateTrip,
    deleteTripFromStore: deleteTripFromStore,
    sanitizeForClient: sanitizeForClient,
    renderReadOnlyBody: renderReadOnlyBody,
    exportReadOnlyHtml: exportReadOnlyHtml
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
