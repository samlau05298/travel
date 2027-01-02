// Travel Planner core logic (shared by index.html and test.js)
// NOTE: Publicly hosted on GitHub Pages — keep zero personal/private booking data here.
(function (root) {
  'use strict';

  var STORAGE_KEY = 'sam_travel_planner_v2';
  var LEGACY_STORAGE_KEY = 'sam_travel_planner_v1';
  var SB_CONFIG_KEY = 'travel_sb_config_v1';
  var TAGS = ['Sight', 'Food', 'Transport', 'Hotel', 'Rest', 'Shopping', 'Tip'];
  var DEFAULT_ORIGIN = { name: 'Kuala Lumpur (KUL)', lat: 2.7456, lng: 101.7072 };

  var PHOTO_PRESETS = {
    hero: './photos/guangzhou-hero.jpg',
    garden: './photos/shunde-garden.jpg',
    food: './photos/canton-dimsum.jpg',
    heritage: './photos/old-guangzhou.jpg',
    cruise: './photos/pearl-river-cruise.jpg',
    shamian: './photos/shamian-island.jpg'
  };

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
    return String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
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

  // Allows https/http OR safe local relative ./photos/... paths (blocks javascript:/data:/..)
  function safeImageUrl(url) {
    var s = String(url || '').trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    if (/^\.?\/?photos\/[a-z0-9._-]+$/i.test(s)) return s;
    return '';
  }

  function inferStopPhoto(item) {
    var explicit = safeImageUrl(item && item.imageUrl);
    if (explicit) return explicit;
    var text = ((item && item.title) || '') + ' ' + ((item && item.note) || '');
    var low = text.toLowerCase();
    var tag = String((item && item.tag) || '').toLowerCase();
    if (/shamian|沙面|white swan/.test(low)) return PHOTO_PRESETS.shamian;
    if (/cruise|pearl river|珠江|tianzi|canton tower|huacheng|花城|广州塔/.test(low)) return PHOTO_PRESETS.cruise;
    if (/qinghui|baomo|garden|park|清晖|宝墨|顺峰山/.test(low)) return PHOTO_PRESETS.garden;
    if (tag === 'food' || /yum cha|dim sum|lunch|dinner|breakfast|milk|banquet|早茶|双皮奶|酒家|点都德/.test(low)) return PHOTO_PRESETS.food;
    if (/chen clan|yongqing|dafo|temple|beijing road|huagai|yide|陈家祠|永庆坊|大佛寺|北京路|华盖路|一德路/.test(low)) return PHOTO_PRESETS.heritage;
    return PHOTO_PRESETS.hero;
  }

  function getTripCover(trip) {
    var explicit = safeImageUrl(trip && trip.coverImage);
    if (explicit) return explicit;
    return PHOTO_PRESETS.hero;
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

  function parseLatLngFromMapUrl(url) {
    var s = String(url || '');
    var m = s.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/) ||
            s.match(/[?&](?:q|query|ll)=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
    if (!m) return null;
    var lat = parseFloat(m[1]);
    var lng = parseFloat(m[2]);
    return validCoord(lat, lng) ? { lat: lat, lng: lng } : null;
  }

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

  // shortcut: haversine-based speed heuristic; live road routes upgrade automatically via free OSRM
  function estimateLeg(lat1, lng1, lat2, lng2) {
    if (!validCoord(lat1, lng1) || !validCoord(lat2, lng2)) return null;
    var straightKm = haversineKm(lat1, lng1, lat2, lng2);
    if (straightKm < 0.08) {
      return { mode: 'same', icon: '📍', km: 0, mins: 0, label: 'Same area' };
    }
    if (straightKm >= 350) {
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

  function weatherInfo(code) {
    var c = Number(code);
    if (c === 0) return { icon: '☀️', label: 'Sunny' };
    if (c <= 3) return { icon: '⛅', label: 'Partly cloudy' };
    if (c <= 48) return { icon: '🌫️', label: 'Misty' };
    if (c <= 67) return { icon: '🌧️', label: 'Rain' };
    if (c <= 77) return { icon: '❄️', label: 'Snow' };
    if (c <= 82) return { icon: '🌦️', label: 'Showers' };
    return { icon: '⛈️', label: 'Storm' };
  }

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
    var limited = pts.slice(0, 11);
    var url = 'https://www.google.com/maps/dir/?api=1' +
      '&origin=' + encodeURIComponent(limited[0]) +
      '&destination=' + encodeURIComponent(limited[limited.length - 1]);
    if (limited.length > 2) {
      url += '&waypoints=' + encodeURIComponent(limited.slice(1, -1).join('|'));
    }
    return url;
  }

  function cleanOrigin(o) {
    if (!o || typeof o !== 'object') return null;
    var lat = typeof o.lat === 'number' ? o.lat : parseFloat(o.lat);
    var lng = typeof o.lng === 'number' ? o.lng : parseFloat(o.lng);
    if (!validCoord(lat, lng)) return null;
    return { name: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : 'Home / Origin', lat: lat, lng: lng };
  }

  var DEFAULT_TRIP = {
    shareSlug: 'sample-trip',
    coverImage: PHOTO_PRESETS.hero,
    origin: clone(DEFAULT_ORIGIN),
    title: 'Sample Trip Itinerary',
    dates: 'Day 1 – Day 2',
    group: 'Travelers',
    logistics: 'Flight & hotel summary (visible to friends and clients)',
    privateNotes: 'Private notes (owner only — never shown or published to client links).',
    reminders: ['Carry passports and travel essentials'],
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
            mapUrl: makeGoogleMapsUrl('Guangzhou China'),
            imageUrl: PHOTO_PRESETS.hero
          }
        ]
      }
    ]
  };

  function createBlankTrip(title) {
    var t = title || 'New Trip';
    return {
      id: makeId(),
      shareSlug: slugify(t) || ('trip-' + Date.now().toString(36)),
      coverImage: PHOTO_PRESETS.hero,
      origin: clone(DEFAULT_ORIGIN),
      title: t,
      dates: '',
      group: '',
      logistics: '',
      privateNotes: '',
      reminders: [''],
      days: [{ title: 'Day 1', note: '', privateNote: '', items: [{ time: '9:00 AM', tag: 'Sight', title: '', note: '', mapUrl: '', imageUrl: '' }] }]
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
      coverImage: typeof data.coverImage === 'string' ? data.coverImage : '',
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
                  mapUrl: typeof item.mapUrl === 'string' ? item.mapUrl : '',
                  imageUrl: typeof item.imageUrl === 'string' ? item.imageUrl : ''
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
      coverImage: safeImageUrl(trip.coverImage) || PHOTO_PRESETS.hero,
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
              mapUrl: safeHttpUrl(it.mapUrl),
              imageUrl: inferStopPhoto(it)
            };
          })
        };
      })
    };
  }

  function getHighlightStops(trip, limit) {
    var picks = [];
    var seenPhotos = {};
    var max = limit || 6;
    (trip.days || []).forEach(function (d, dIdx) {
      (d.items || []).forEach(function (it) {
        if (picks.length >= max) return;
        if (!it.title || it.tag === 'Rest' || it.tag === 'Transport') return;
        var photo = inferStopPhoto(it);
        if (picks.length < 4 && seenPhotos[photo]) return;
        seenPhotos[photo] = true;
        picks.push({ dayNum: dIdx + 1, item: it, photo: photo });
      });
    });
    return picks;
  }

  function renderReadOnlyBody(trip) {
    var pub = sanitizeForClient(trip);
    var cover = getTripCover(pub);
    var totalStops = 0;
    pub.days.forEach(function (d) { totalStops += d.items.length; });
    var highlights = getHighlightStops(pub, 4);
    var html = [];

    // Lush Visual Hero Banner
    html.push('<header class="ro-hero">');
    html.push('<div class="ro-hero-media"><img src="' + esc(cover) + '" alt="' + esc(pub.title) + '"></div>');
    html.push('<div class="ro-hero-content">');
    html.push('<span class="ro-kicker">Travel itinerary</span>');
    html.push('<h1>' + esc(pub.title) + '</h1>');
    html.push('<div class="ro-stats">');
    html.push('<div class="ro-stat"><strong>' + pub.days.length + ' Days</strong><span>Planned route</span></div>');
    if (pub.group) html.push('<div class="ro-stat"><strong>' + esc(pub.group) + '</strong><span>Travelers</span></div>');
    html.push('<div class="ro-stat"><strong>' + totalStops + ' Stops</strong><span>Sights &amp; food</span></div>');
    html.push('</div>');
    if (pub.dates) html.push('<div class="ro-date-pill">📅 ' + esc(pub.dates) + '</div>');
    html.push('</div></header>');

    if (pub.logistics) {
      html.push('<section class="ro-panel ro-logistics">');
      html.push('<h2>Flights &amp; hotels</h2><p>' + esc(pub.logistics) + '</p>');
      html.push('</section>');
    }

    // Visual Highlight Photo Cards Strip
    if (highlights.length) {
      html.push('<section class="ro-highlights">');
      html.push('<div class="ro-sec-head"><h2>Trip highlights</h2></div>');
      html.push('<div class="ro-hl-grid">');
      highlights.forEach(function (h) {
        var mapBtn = h.item.mapUrl
          ? '<a class="ro-hl-map" href="' + esc(h.item.mapUrl) + '" target="_blank" rel="noopener noreferrer">📍 Map</a>'
          : '';
        html.push(
          '<article class="ro-hl-card">' +
            '<div class="ro-hl-img"><img src="' + esc(h.photo) + '" alt="' + esc(h.item.title) + '" loading="lazy">' +
              '<span class="ro-hl-day">Day ' + h.dayNum + '</span>' +
            '</div>' +
            '<div class="ro-hl-body">' +
              '<div class="ro-hl-title">' + esc(h.item.title) + '</div>' +
              '<div class="ro-hl-meta"><span>' + esc(h.item.tag) + '</span>' + mapBtn + '</div>' +
            '</div>' +
          '</article>'
        );
      });
      html.push('</div></section>');
    }

    if (pub.reminders.length) {
      html.push('<section class="ro-panel ro-reminders">');
      html.push('<h2>Before you go</h2><ul>');
      pub.reminders.forEach(function (r) {
        html.push('<li>' + esc(r) + '</li>');
      });
      html.push('</ul></section>');
    }

    pub.days.forEach(function (day, idx) {
      html.push('<section class="ro-panel ro-day">');
      html.push('<div class="ro-day-head"><span class="ro-day-num">Day ' + (idx + 1) + '</span><div><h2>' + esc(day.title) + '</h2>');
      if (day.note) html.push('<p class="ro-day-note">' + esc(day.note) + '</p>');
      html.push('</div></div>');
      if (day.items.length) {
        html.push('<div class="ro-stops">');
        day.items.forEach(function (it) {
          var tagClass = 'tag-' + String(it.tag || 'Sight').toLowerCase();
          var mapLink = it.mapUrl
            ? '<a class="map-link" href="' + esc(it.mapUrl) + '" target="_blank" rel="noopener noreferrer">📍 Google Maps</a>'
            : '';
          var thumb = safeImageUrl(it.imageUrl) || inferStopPhoto(it);
          html.push('<article class="ro-stop">');
          html.push('<img class="ro-stop-thumb" src="' + esc(thumb) + '" alt="' + esc(it.title) + '" loading="lazy">');
          html.push('<div class="ro-stop-body">');
          html.push(
            '<div class="ro-stop-meta">' +
              '<span class="ro-time">' + esc(it.time) + '</span>' +
              '<span class="tag ' + tagClass + '">' + esc(it.tag) + '</span>' +
              mapLink +
            '</div>'
          );
          html.push('<h3 class="ro-stop-title">' + esc(it.title) + '</h3>');
          if (it.note) html.push('<p class="ro-stop-note">' + esc(it.note) + '</p>');
          html.push('</div></article>');
        });
        html.push('</div>');
      }
      html.push('</section>');
    });

    return html.join('\n');
  }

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
      ':root{--sand:#f4f2ec;--card:#ffffff;--ink:#132a2e;--muted:#52696d;--teal:#1f6b6b;--teal-soft:#e6f2f1;--line:#e5e2d9;--fs:15.5px}\n' +
      '*{box-sizing:border-box}body{margin:0;background:var(--sand);color:var(--ink);font:var(--fs)/1.6 "Plus Jakarta Sans",-apple-system,BlinkMacSystemFont,sans-serif;font-variant-numeric:tabular-nums}\n' +
      'body.large-text{--fs:19px}\n' +
      '.wrap{max-width:860px;margin:0 auto;padding:18px 16px 64px}\n' +
      '.bar{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:18px;flex-wrap:wrap}\n' +
      '.badge{font-size:12.5px;font-weight:700;color:var(--teal);background:var(--teal-soft);padding:6px 12px;border-radius:999px}\n' +
      '.bar-actions{display:flex;gap:8px}\n' +
      'button{font:600 13px/1 inherit;padding:9px 14px;border-radius:999px;border:1px solid var(--line);background:#fff;color:var(--ink);cursor:pointer}\n' +
      'button:hover{background:#eceae2}\n' +
      '.ro-hero{background:var(--card);border-radius:24px;overflow:hidden;box-shadow:0 12px 32px rgba(19,42,46,.08);display:grid;grid-template-columns:1.15fr 1fr;margin-bottom:18px}\n' +
      '.ro-hero-content{padding:28px 26px;display:flex;flex-direction:column;justify-content:center;order:1}\n' +
      '.ro-hero-media{order:2;min-height:240px;position:relative}.ro-hero-media img{width:100%;height:100%;object-fit:cover;display:block}\n' +
      '.ro-kicker{font-size:12px;font-weight:700;color:var(--teal);margin-bottom:6px}\n' +
      '.ro-hero h1{margin:0 0 14px;font:600 clamp(1.7rem,3.4vw,2.35rem)/1.12 "Fraunces",Georgia,serif;letter-spacing:-0.02em}\n' +
      '.ro-stats{display:flex;flex-wrap:wrap;gap:14px 22px;margin-bottom:16px}\n' +
      '.ro-stat strong{display:block;font-size:.95em;color:var(--ink)}.ro-stat span{font-size:12px;color:var(--muted)}\n' +
      '.ro-date-pill{display:inline-flex;align-self:flex-start;background:var(--teal);color:#fff;font-size:13px;font-weight:600;padding:8px 14px;border-radius:999px}\n' +
      '.ro-panel{background:var(--card);border-radius:22px;padding:22px 24px;box-shadow:0 8px 24px rgba(19,42,46,.05);margin-bottom:18px}\n' +
      '.ro-panel h2{margin:0 0 10px;font:600 1.25em/1.25 "Fraunces",Georgia,serif}\n' +
      '.ro-logistics p{margin:0;color:var(--muted);font-size:.95em}\n' +
      '.ro-highlights{margin-bottom:20px}.ro-sec-head h2{margin:0 0 12px;font:600 1.25em/1.25 "Fraunces",Georgia,serif}\n' +
      '.ro-hl-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}\n' +
      '.ro-hl-card{background:#fff;border-radius:18px;overflow:hidden;box-shadow:0 8px 22px rgba(19,42,46,.06)}\n' +
      '.ro-hl-img{position:relative;height:130px}.ro-hl-img img{width:100%;height:100%;object-fit:cover;display:block}\n' +
      '.ro-hl-day{position:absolute;top:8px;left:8px;background:rgba(19,42,46,.78);color:#fff;font-size:11px;font-weight:600;padding:3px 8px;border-radius:999px}\n' +
      '.ro-hl-body{padding:10px 12px}.ro-hl-title{font-weight:700;font-size:13px;line-height:1.3;margin-bottom:6px}\n' +
      '.ro-hl-meta{display:flex;justify-content:space-between;align-items:center;font-size:11.5px;color:var(--muted)}\n' +
      '.ro-hl-map{color:var(--teal);font-weight:700;text-decoration:none}\n' +
      '.ro-reminders ul{margin:8px 0 0;padding-left:20px;color:#324a4e}.ro-reminders li{margin:7px 0}\n' +
      '.ro-day-head{display:flex;align-items:flex-start;gap:12px;margin-bottom:16px}\n' +
      '.ro-day-num{background:var(--teal);color:#fff;font-size:12px;font-weight:700;padding:5px 11px;border-radius:999px;white-space:nowrap;margin-top:2px}\n' +
      '.ro-day-note{margin:4px 0 0;color:var(--muted);font-size:.93em}\n' +
      '.ro-stops{display:flex;flex-direction:column;gap:14px}\n' +
      '.ro-stop{display:grid;grid-template-columns:108px 1fr;gap:14px;padding:12px;border-radius:16px;background:#faf9f6;border:1px solid #eceae2;align-items:start}\n' +
      '.ro-stop-thumb{width:108px;height:82px;border-radius:12px;object-fit:cover;display:block}\n' +
      '.ro-stop-meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px}\n' +
      '.ro-time{font-weight:700;font-size:12.5px;color:var(--teal)}\n' +
      '.ro-stop-title{margin:0;font-size:1.02em;font-weight:700;line-height:1.3}\n' +
      '.ro-stop-note{margin:4px 0 0;color:#41585c;font-size:.92em}\n' +
      '.tag{font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:#e8eeed;color:#334e52}\n' +
      '.tag-food{background:#fef3c7;color:#92400e}.tag-sight{background:#dff2f6;color:#0e5a6f}\n' +
      '.tag-transport{background:#ede9fe;color:#5b21b6}.tag-hotel{background:#ffedd5;color:#9a3412}\n' +
      '.tag-rest{background:#dcfce7;color:#166534}.tag-shopping{background:#fce7f3;color:#9d174d}\n' +
      '.map-link{display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:700;color:var(--teal);background:var(--teal-soft);padding:3px 10px;border-radius:999px;text-decoration:none}\n' +
      '.map-link:hover{background:#d0e7e5}\n' +
      '@media(max-width:740px){.ro-hero{grid-template-columns:1fr}.ro-hero-media{order:1;height:210px}.ro-hero-content{order:2;padding:20px}.ro-hl-grid{grid-template-columns:repeat(2,1fr)}}\n' +
      '@media(max-width:520px){.ro-stop{grid-template-columns:84px 1fr;gap:10px}.ro-stop-thumb{width:84px;height:72px}}\n' +
      '@media print{body{background:#fff}.bar{display:none}.ro-hero,.ro-panel,.ro-hl-card{box-shadow:none;border:1px solid #d5d2c8;break-inside:avoid}}\n' +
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
    PHOTO_PRESETS: PHOTO_PRESETS,
    DEFAULT_TRIP: DEFAULT_TRIP,
    DEFAULT_ORIGIN: DEFAULT_ORIGIN,
    esc: esc,
    clone: clone,
    slugify: slugify,
    makeId: makeId,
    makeGoogleMapsUrl: makeGoogleMapsUrl,
    safeHttpUrl: safeHttpUrl,
    safeImageUrl: safeImageUrl,
    inferStopPhoto: inferStopPhoto,
    getTripCover: getTripCover,
    getHighlightStops: getHighlightStops,
    weatherInfo: weatherInfo,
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
