(function() {
  const API_BASE = '/api';
  const PAGE_SIZE = 20;
  const state = {
    token: localStorage.getItem('authToken') || localStorage.getItem('token') || '',
    page: 1,
    totalPages: 1,
    totalItems: 0,
    searchTerm: '',
    searchTimer: null,
    categories: [],
    regions: [],
    sources: [],
    herbs: [],
    editingId: '',
    mediaHerbName: '',
    mediaBusy: false,
    pendingMedia: { image: null, video: null },
    pendingMediaUrls: []
  };

  const els = {};

  document.addEventListener('DOMContentLoaded', init);

  async function init() {
    cacheElements();
    if (!state.token) {
      window.location.href = 'login.html';
      return;
    }

    bindEvents();
    window.addEventListener('admin:herbs-changed', function() {
      loadDictionaries().catch(function() {});
      loadHerbs().catch(function() {});
    });
    try {
      const profile = await apiGet('/auth/profile');
      const user = unwrap(profile);
      localStorage.setItem('userInfo', JSON.stringify({ ...user, isLoggedIn: true }));
      if (user.role !== 'admin') {
        showGate('当前账号没有管理权限。');
        return;
      }

      els.panel.hidden = false;
      await Promise.all([loadDictionaries(), loadHerbs()]);
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        clearAuth();
        showGate('登录已过期，请重新登录。', 'login.html', '重新登录');
        return;
      }
      showGate('无权限访问。');
    }
  }

  function cacheElements() {
    els.gate = document.getElementById('adminGate');
    els.gateMessage = document.getElementById('adminGateMessage');
    els.panel = document.getElementById('adminPanel');
    els.message = document.getElementById('adminMessage');
    els.rows = document.getElementById('adminHerbRows');
    els.status = document.getElementById('herbListStatus');
    els.search = document.getElementById('adminHerbSearch');
    els.resetSearch = document.getElementById('resetAdminSearch');
    els.prev = document.getElementById('prevHerbPage');
    els.next = document.getElementById('nextHerbPage');
    els.pageInfo = document.getElementById('herbPageInfo');
    els.newBtn = document.getElementById('newHerbBtn');
    els.modal = document.getElementById('herbFormModal');
    els.form = document.getElementById('herbAdminForm');
    els.formTitle = document.getElementById('herbFormTitle');
    els.saveBtn = document.getElementById('saveHerbBtn');
    els.mediaSection = document.getElementById('herbMediaSection');
    els.imageList = document.getElementById('herbImageList');
    els.videoList = document.getElementById('herbVideoList');
    els.imageUpload = document.getElementById('herbImageUpload');
    els.videoUpload = document.getElementById('herbVideoUpload');
    els.mediaStatus = document.getElementById('herbMediaStatus');
    els.mediaHint = document.getElementById('herbMediaHint');
  }

  function bindEvents() {
    els.search.addEventListener('input', function(event) {
      state.searchTerm = event.target.value.trim();
      clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(function() {
        state.page = 1;
        loadHerbs();
      }, 300);
    });
    els.resetSearch.addEventListener('click', function() {
      state.searchTerm = '';
      els.search.value = '';
      state.page = 1;
      loadHerbs();
    });
    els.prev.addEventListener('click', function() {
      if (state.page <= 1) return;
      state.page -= 1;
      loadHerbs();
    });
    els.next.addEventListener('click', function() {
      if (state.page >= state.totalPages) return;
      state.page += 1;
      loadHerbs();
    });
    els.newBtn.addEventListener('click', function() { openForm(); });
    els.form.addEventListener('submit', saveHerb);
    document.querySelectorAll('[data-close-admin-modal]').forEach(function(node) {
      node.addEventListener('click', closeForm);
    });
    els.rows.addEventListener('click', function(event) {
      const editId = event.target.closest('[data-edit-herb]')?.dataset.editHerb;
      const deleteId = event.target.closest('[data-delete-herb]')?.dataset.deleteHerb;
      if (editId) editHerb(editId);
      if (deleteId) deleteHerb(deleteId);
    });
    if (els.imageUpload) {
      els.imageUpload.addEventListener('change', function(event) {
        const file = event.target.files && event.target.files[0];
        if (file) handleMediaFileSelected(file, 'image');
        els.imageUpload.value = '';
      });
    }
    if (els.videoUpload) {
      els.videoUpload.addEventListener('change', function(event) {
        const file = event.target.files && event.target.files[0];
        if (file) handleMediaFileSelected(file, 'video');
        els.videoUpload.value = '';
      });
    }
    if (els.imageList) {
      els.imageList.addEventListener('click', function(event) {
        const delBtn = event.target.closest('[data-media-delete]');
        if (delBtn) { deleteHerbMedia('image', delBtn.getAttribute('data-media-delete')); return; }
        const pendBtn = event.target.closest('[data-media-remove-pending]');
        if (pendBtn) removePendingMedia('image');
      });
    }
    if (els.videoList) {
      els.videoList.addEventListener('click', function(event) {
        const delBtn = event.target.closest('[data-media-delete]');
        if (delBtn) { deleteHerbMedia('video', delBtn.getAttribute('data-media-delete')); return; }
        const pendBtn = event.target.closest('[data-media-remove-pending]');
        if (pendBtn) removePendingMedia('video');
      });
    }
  }

  async function loadDictionaries() {
    const [categories, regions, sources] = await Promise.all([
      apiGet('/herb-categories'),
      apiGet('/herb-regions'),
      apiGet('/herb-sources')
    ]);
    state.categories = unwrapList(categories, 'categories');
    state.regions = unwrapList(regions, 'regions');
    state.sources = unwrapList(sources, 'sources');
    renderSelect('herbCategory', state.categories, '选择分类');
    renderSelect('herbRegion', state.regions, '选择产地');
    renderSelect('herbSource', state.sources, '选择来源');
  }

  async function loadHerbs() {
    setListStatus('正在加载药材...');
    try {
      let response;
      if (state.searchTerm) {
        response = await apiGet('/herbs/search?q=' + encodeURIComponent(state.searchTerm));
        const data = unwrap(response) || {};
        state.herbs = data.herbs || [];
        state.totalItems = Number(data.total || state.herbs.length);
        state.totalPages = 1;
        state.page = 1;
      } else {
        response = await apiGet('/herbs?page=' + state.page + '&limit=' + PAGE_SIZE);
        const data = unwrap(response) || {};
        state.herbs = data.herbs || [];
        const pagination = data.pagination || {};
        state.totalItems = Number(pagination.total_items || state.herbs.length);
        state.totalPages = Number(pagination.total_pages || 1);
        state.page = Number(pagination.current_page || state.page);
      }
      renderHerbs();
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        showGate('登录已过期或无管理权限。', 'login.html', '重新登录');
        return;
      }
      setListStatus('操作失败，请稍后重试');
    }
  }

  function renderHerbs() {
    if (!state.herbs.length) {
      els.rows.innerHTML = '';
      setListStatus('暂无药材数据');
    } else {
      setListStatus('');
      els.rows.innerHTML = state.herbs.map(function(herb) {
        const category = herb.category_name || herb.category || '-';
        const region = herb.region_name || herb.region || '-';
        const summary = herb.description || herb.efficacy || '-';
        return '<tr>' +
          '<td><strong>' + escapeHtml(herb.name || '-') + '</strong>' + (herb.is_common || herb.isCommon ? '<span class="admin-pill">常用</span>' : '') + '</td>' +
          '<td>' + escapeHtml(category) + '</td>' +
          '<td>' + escapeHtml(region) + '</td>' +
          '<td class="admin-summary">' + escapeHtml(summary) + '</td>' +
          '<td class="admin-actions-cell">' +
            '<button type="button" class="btn secondary" data-edit-herb="' + escapeAttr(herb.id) + '">编辑</button>' +
            '<button type="button" class="btn danger-secondary" data-delete-herb="' + escapeAttr(herb.id) + '">删除</button>' +
          '</td>' +
        '</tr>';
      }).join('');
    }
    renderPagination();
  }

  function renderPagination() {
    els.pageInfo.textContent = state.searchTerm
      ? '当前搜索显示 ' + state.herbs.length + ' 条'
      : '第 ' + state.page + ' 页 / 共 ' + state.totalPages + ' 页';
    els.prev.disabled = Boolean(state.searchTerm) || state.page <= 1;
    els.next.disabled = Boolean(state.searchTerm) || state.page >= state.totalPages;
  }

  async function editHerb(id) {
    try {
      showMessage('', '');
      const response = await apiGet('/herbs/' + encodeURIComponent(id));
      const herb = unwrap(response)?.herb || unwrap(response) || {};
      openForm(herb);
    } catch (error) {
      showMessage('操作失败，请稍后重试', 'error');
    }
  }

  async function deleteHerb(id) {
    if (!confirm('确定要删除这味药材吗？此操作不可撤销。')) return;
    try {
      await apiRequest('/herbs/' + encodeURIComponent(id), { method: 'DELETE' });
      showMessage('药材已删除。', 'success');
      await loadHerbs();
    } catch (error) {
      if (error.status === 401 || error.status === 403) showGate('登录已过期或无管理权限。', 'login.html', '重新登录');
      else showMessage('操作失败，请稍后重试', 'error');
    }
  }

  function openForm(herb) {
    const data = herb || {};
    state.editingId = data.id || '';
    els.formTitle.textContent = state.editingId ? '编辑药材' : '新增药材';
    setValue('herbId', data.id || '');
    setValue('herbName', data.name || '');
    setValue('herbPinyin', data.pinyin || '');
    setValue('herbAlias', data.alias || '');
    setValue('herbCategory', data.category_id || data.categoryId || '');
    setValue('herbRegion', data.region_id || data.regionId || '');
    setValue('herbSource', data.source_id || data.sourceId || '');
    setValue('herbDescription', data.description || '');
    setValue('herbEfficacy', data.efficacy || '');
    setValue('herbUsage', data.usage_dosage || data.usageDosage || '');
    setValue('herbCaution', data.caution || '');
    state.mediaHerbName = data.name || '';
    state.pendingMedia = { image: null, video: null };
    revokePendingMediaUrls();
    if (els.mediaSection) els.mediaSection.hidden = false;
    if (state.editingId && state.mediaHerbName) {
      if (els.mediaHint) els.mediaHint.textContent = '上传后保存为「药材名.扩展名」，AI 问答、药材详情和统计看板会直接使用；同类素材上传新文件会替换旧文件（可在最近修改记录中撤销）。';
      showMediaStatus('', '');
      loadHerbMedia(state.mediaHerbName);
    } else {
      if (els.mediaHint) els.mediaHint.textContent = '先选择图片或视频，点击“保存”后会立即上传并绑定到新药材（同类素材只保留一个，单个文件不超过 100MB）。';
      renderPendingMedia();
      showMediaStatus('', '');
    }
    els.modal.hidden = false;
    document.getElementById('herbName').focus();
  }

  function closeForm() {
    els.modal.hidden = true;
    state.editingId = '';
    state.mediaHerbName = '';
    state.pendingMedia = { image: null, video: null };
    revokePendingMediaUrls();
    if (els.mediaSection) els.mediaSection.hidden = true;
    if (els.imageList) els.imageList.innerHTML = '';
    if (els.videoList) els.videoList.innerHTML = '';
    showMediaStatus('', '');
    els.form.reset();
  }

  async function saveHerb(event) {
    event.preventDefault();
    const payload = getFormPayload();
    if (!payload.name) {
      showMessage('请填写药材名称。', 'error');
      return;
    }

    const originalText = els.saveBtn.textContent;
    try {
      els.saveBtn.disabled = true;
      els.saveBtn.textContent = '保存中...';
      if (state.editingId) {
        await apiRequest('/herbs/' + encodeURIComponent(state.editingId), {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
        showMessage('药材已更新。', 'success');
        closeForm();
        await loadHerbs();
      } else {
        await apiRequest('/herbs', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        const pendingEntries = [
          ['image', state.pendingMedia.image],
          ['video', state.pendingMedia.video]
        ].filter(function(entry) { return Boolean(entry[1]); });
        let failedMedia = [];
        if (pendingEntries.length) {
          els.saveBtn.textContent = '上传素材...';
          failedMedia = await uploadPendingMediaAfterCreate(payload.name, pendingEntries);
        }
        if (failedMedia.length) {
          showMessage('药材已新增，但部分素材上传失败：' + failedMedia.join('；'), 'error');
        } else {
          showMessage(pendingEntries.length ? '药材已新增，多媒体素材已上传。' : '药材已新增。', 'success');
        }
        closeForm();
        await loadHerbs();
      }
    } catch (error) {
      if (error.status === 401 || error.status === 403) showGate('登录已过期或无管理权限。', 'login.html', '重新登录');
      else showMessage(error.userMessage || '操作失败，请稍后重试', 'error');
    } finally {
      els.saveBtn.disabled = false;
      els.saveBtn.textContent = originalText;
    }
  }

  function getFormPayload() {
    return {
      name: getValue('herbName').trim(),
      pinyin: emptyToNull(getValue('herbPinyin').trim()),
      alias: emptyToNull(getValue('herbAlias').trim()),
      category_id: numberOrNull(getValue('herbCategory')),
      region_id: numberOrNull(getValue('herbRegion')),
      source_id: numberOrNull(getValue('herbSource')),
      description: getValue('herbDescription').trim(),
      efficacy: getValue('herbEfficacy').trim(),
      usage_dosage: getValue('herbUsage').trim(),
      caution: getValue('herbCaution').trim()
    };
  }

  async function apiGet(path) {
    return apiRequest(path, { method: 'GET' });
  }

  async function apiRequest(path, options) {
    const opts = options || {};
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    if (opts.body instanceof FormData) delete headers['Content-Type'];
    headers.Authorization = 'Bearer ' + state.token;
    const response = await fetch(API_BASE + path, Object.assign({}, opts, { headers }));
    const data = await response.json().catch(function() { return {}; });
    if (!response.ok || data.success === false) {
      const error = new Error('REQUEST_FAILED');
      error.status = response.status;
      error.userMessage = normalizeError(data);
      throw error;
    }
    return data;
  }

  function unwrap(response) {
    return response && response.data !== undefined ? response.data : response;
  }

  function unwrapList(response, key) {
    const data = unwrap(response);
    if (Array.isArray(data)) return data;
    return data?.[key] || [];
  }

  function normalizeError(data) {
    if (data?.errors && data.errors.length) return data.errors[0].message || '操作失败，请稍后重试';
    return data?.message || '操作失败，请稍后重试';
  }

  function renderSelect(id, items, placeholder) {
    const el = document.getElementById(id);
    el.innerHTML = '<option value="">' + escapeHtml(placeholder) + '</option>' + items.map(function(item) {
      return '<option value="' + escapeAttr(item.id) + '">' + escapeHtml(item.name || '') + '</option>';
    }).join('');
  }

  function setValue(id, value) {
    document.getElementById(id).value = value == null ? '' : String(value);
  }

  function getValue(id) {
    return document.getElementById(id).value || '';
  }

  function emptyToNull(value) {
    return value === '' ? null : value;
  }

  function numberOrNull(value) {
    return value ? Number(value) : null;
  }

  function setListStatus(text) {
    els.status.textContent = text;
    els.status.hidden = !text;
  }

  function showMessage(text, type) {
    els.message.textContent = text || '';
    els.message.className = 'profile-message ' + (type || '');
  }

  function showGate(message, href, label) {
    els.panel.hidden = true;
    els.gate.hidden = false;
    els.gateMessage.textContent = message;
    const link = els.gate.querySelector('a');
    link.href = href || 'index.html';
    link.textContent = label || '返回首页';
  }

  function clearAuth() {
    localStorage.removeItem('authToken');
    localStorage.removeItem('token');
    localStorage.removeItem('userInfo');
  }

  // =============================================
  // 弹窗内多媒体素材（图片 / 视频）
  // =============================================
  function showMediaStatus(text, type) {
    if (!els.mediaStatus) return;
    els.mediaStatus.textContent = text || '';
    els.mediaStatus.className = 'admin-media-status' + (type ? ' ' + type : '');
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }

  function mediaItemHtml(item, kind) {
    const url = item && item.url ? item.url : '';
    const filename = item && item.filename ? item.filename : '';
    const preview = kind === 'video'
      ? '<video class="admin-media-thumb" src="' + escapeAttr(url) + '" preload="metadata" muted controls></video>'
      : '<img class="admin-media-thumb" src="' + escapeAttr(url) + '" alt="' + escapeAttr(filename || '药材图片') + '">';
    return '<div class="admin-media-item">' + preview +
      '<div class="admin-media-meta"><span class="admin-media-name" title="' + escapeAttr(filename) + '">' + escapeHtml(filename) + '</span>' +
      '<span class="admin-media-size">' + escapeHtml(formatBytes(item && item.size)) + '</span></div>' +
      '<button type="button" class="btn danger-secondary admin-media-del" data-media-delete="' + escapeAttr(filename) + '">删除</button>' +
      '</div>';
  }

  function renderMediaLists(data) {
    const images = (data && data.images) || [];
    const videos = (data && data.videos) || [];
    if (els.imageList) {
      els.imageList.innerHTML = images.length
        ? images.map(function(item) { return mediaItemHtml(item, 'image'); }).join('')
        : '<span class="admin-media-empty">暂无图片素材</span>';
    }
    if (els.videoList) {
      els.videoList.innerHTML = videos.length
        ? videos.map(function(item) { return mediaItemHtml(item, 'video'); }).join('')
        : '<span class="admin-media-empty">暂无视频素材</span>';
    }
  }

  async function loadHerbMedia(name) {
    if (!name) return;
    showMediaStatus('正在读取素材…', '');
    try {
      const response = await apiGet('/herbs-manage/' + encodeURIComponent(name) + '/media');
      if (state.mediaHerbName !== name) return;
      renderMediaLists(unwrap(response) || {});
      showMediaStatus('', '');
    } catch (error) {
      showMediaStatus('读取素材失败：' + (error.userMessage || error.message || '请稍后重试'), 'error');
    }
  }

  async function uploadHerbMedia(file, kind) {
    if (!state.mediaHerbName || state.mediaBusy) return;
    if (file.size > 100 * 1024 * 1024) {
      showMediaStatus('文件过大：视频/图片不能超过 100MB', 'error');
      return;
    }
    state.mediaBusy = true;
    showMediaStatus('正在上传 ' + file.name + '…', '');
    try {
      const form = new FormData();
      form.append('file', file);
      const response = await fetch(API_BASE + '/herbs-manage/' + encodeURIComponent(state.mediaHerbName) + '/media', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + state.token },
        body: form
      });
      const data = await response.json().catch(function() { return {}; });
      if (!response.ok || data.success === false) throw new Error(data.message || '上传失败');
      renderMediaLists(data.data || {});
      showMediaStatus(data.message || '上传成功', 'success');
    } catch (error) {
      showMediaStatus(error.message || '上传失败，请稍后重试', 'error');
    } finally {
      state.mediaBusy = false;
    }
  }

  async function deleteHerbMedia(kind, filename) {
    if (!state.mediaHerbName || state.mediaBusy) return;
    if (!confirm('确定删除素材「' + filename + '」吗？删除后可在最近修改记录中撤销。')) return;
    state.mediaBusy = true;
    showMediaStatus('正在删除 ' + filename + '…', '');
    try {
      const response = await apiRequest('/herbs-manage/' + encodeURIComponent(state.mediaHerbName) + '/media/' + encodeURIComponent(kind) + '/' + encodeURIComponent(filename), { method: 'DELETE' });
      renderMediaLists(unwrap(response) || {});
      showMediaStatus('素材已删除（可在最近修改记录中撤销）', 'success');
    } catch (error) {
      showMediaStatus(error.userMessage || error.message || '删除失败，请稍后重试', 'error');
    } finally {
      state.mediaBusy = false;
    }
  }

  // ---------- 新增药材时暂存的待上传素材 ----------
  function revokePendingMediaUrls() {
    (state.pendingMediaUrls || []).forEach(function(url) { try { URL.revokeObjectURL(url); } catch (e) {} });
    state.pendingMediaUrls = [];
  }

  function handleMediaFileSelected(file, kind) {
    if (!file) return;
    if (state.editingId) {
      uploadHerbMedia(file, kind);
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      showMediaStatus('文件过大：视频/图片不能超过 100MB', 'error');
      return;
    }
    state.pendingMedia[kind] = file;
    renderPendingMedia();
    showMediaStatus('已选择' + (kind === 'video' ? '视频' : '图片') + '：' + file.name + '（保存药材后自动上传）', 'success');
  }

  function removePendingMedia(kind) {
    state.pendingMedia[kind] = null;
    renderPendingMedia();
    showMediaStatus('已移除待上传素材', '');
  }

  function pendingMediaItemHtml(file, kind) {
    const url = URL.createObjectURL(file);
    state.pendingMediaUrls.push(url);
    const preview = kind === 'video'
      ? '<video class="admin-media-thumb" src="' + escapeAttr(url) + '" preload="metadata" muted controls></video>'
      : '<img class="admin-media-thumb" src="' + escapeAttr(url) + '" alt="' + escapeAttr(file.name || '待上传图片') + '">';
    return '<div class="admin-media-item">' + preview +
      '<div class="admin-media-meta"><span class="admin-media-name" title="' + escapeAttr(file.name) + '">' + escapeHtml(file.name) + '</span>' +
      '<span class="admin-media-size">' + escapeHtml(formatBytes(file.size)) + ' · 待上传</span></div>' +
      '<button type="button" class="btn danger-secondary admin-media-del" data-media-remove-pending="' + escapeAttr(kind) + '">移除</button>' +
      '</div>';
  }

  function renderPendingMedia() {
    revokePendingMediaUrls();
    const img = state.pendingMedia.image;
    const vid = state.pendingMedia.video;
    if (els.imageList) {
      els.imageList.innerHTML = img ? pendingMediaItemHtml(img, 'image') : '<span class="admin-media-empty">暂无图片素材</span>';
    }
    if (els.videoList) {
      els.videoList.innerHTML = vid ? pendingMediaItemHtml(vid, 'video') : '<span class="admin-media-empty">暂无视频素材</span>';
    }
  }

  async function uploadPendingMediaAfterCreate(herbName, entries) {
    const failed = [];
    for (const entry of entries) {
      const kind = entry[0];
      const file = entry[1];
      try {
        const form = new FormData();
        form.append('file', file);
        const response = await fetch(API_BASE + '/herbs-manage/' + encodeURIComponent(herbName) + '/media', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + state.token },
          body: form
        });
        const data = await response.json().catch(function() { return {}; });
        if (!response.ok || data.success === false) throw new Error(data.message || '上传失败');
      } catch (error) {
        failed.push((kind === 'video' ? '视频' : '图片') + '：' + (error.message || '上传失败'));
      }
    }
    return failed;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeAttr(value) {
    return escapeHtml(value);
  }
})();
