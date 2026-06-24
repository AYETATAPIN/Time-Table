<template>
  <Dialog
    v-model:visible="visible"
    modal
    :draggable="false"
    header="Доступ по ссылке"
    :style="{ width: '640px', maxWidth: '96vw' }"
    class="share-dialog"
    @show="loadShares"
  >
    <div class="share-dialog-body">
      <Message v-if="error" severity="error" :closable="false">{{ error }}</Message>
      <Message v-if="notice" severity="success" :closable="false">{{ notice }}</Message>

      <section v-for="item in sections" :key="item.permission" class="share-section">
        <div class="share-section-head">
          <div>
            <h3>{{ item.title }}</h3>
            <p>{{ item.description }}</p>
          </div>
          <Tag :severity="shareFor(item.permission).active ? 'success' : 'secondary'" :value="shareFor(item.permission).active ? 'Активна' : 'Не создана'" />
        </div>

        <div v-if="shareFor(item.permission).active" class="share-link-row">
          <InputText
            class="share-input"
            readonly
            :modelValue="shareFor(item.permission).url || 'Ссылка активна, но текущий URL недоступен'"
          />
          <Button
            icon="pi pi-copy"
            label="Копировать"
            :disabled="!shareFor(item.permission).url"
            @click="copyLink(item.permission)"
          />
        </div>

        <p v-if="shareFor(item.permission).active && !shareFor(item.permission).url" class="share-hint">
          Backend хранит только hash токена, поэтому старую ссылку нельзя показать повторно. Создайте новую ссылку, чтобы скопировать свежий URL.
        </p>

        <div class="share-actions">
          <Button
            v-if="!shareFor(item.permission).active"
            icon="pi pi-link"
            label="Создать ссылку"
            :loading="isBusy(item.permission)"
            @click="createShare(item.permission)"
          />
          <Button
            v-else
            icon="pi pi-refresh"
            label="Отозвать и создать новую"
            severity="warning"
            outlined
            :loading="isBusy(item.permission)"
            @click="rotateShare(item.permission)"
          />
        </div>

        <div v-if="shareFor(item.permission).active && item.permission === 'edit'" class="share-grants-list">
          <div v-if="loadingGrants" class="grants-loading">
            <i class="pi pi-spin pi-spinner"></i> Загрузка списка пользователей...
          </div>
          <div v-else>
            <!-- Активные соавторы -->
            <div class="grants-sub-section">
              <h4 class="grants-list-title">Соавторы холста ({{ activeGrants.length }})</h4>
              <div v-if="activeGrants.length === 0" class="grants-empty">
                Никто еще не присоединился по ссылке.
              </div>
              <ul v-else class="grants-items">
                <li v-for="grant in activeGrants" :key="grant.id" class="grant-item">
                  <div class="grant-user-info">
                    <i class="pi pi-user grant-avatar"></i>
                    <div class="grant-details">
                      <span class="grant-name">{{ grant.display_name || grant.email }}</span>
                      <span class="grant-email" v-if="grant.display_name">{{ grant.email }}</span>
                    </div>
                  </div>
                  <Button
                    icon="pi pi-user-minus"
                    severity="danger"
                    text
                    rounded
                    title="Заблокировать доступ"
                    @click="kickUser(grant.user_id)"
                    :loading="kickingUserId === grant.user_id"
                  />
                </li>
              </ul>
            </div>

            <!-- Заблокированные соавторы -->
            <div class="grants-sub-section blacklist-section" v-if="bannedGrants.length > 0">
              <h4 class="grants-list-title blacklist-title">Черный список ({{ bannedGrants.length }})</h4>
              <ul class="grants-items">
                <li v-for="grant in bannedGrants" :key="grant.id" class="grant-item banned-item">
                  <div class="grant-user-info">
                    <i class="pi pi-user-ban grant-avatar banned-avatar"></i>
                    <div class="grant-details">
                      <span class="grant-name banned-name">{{ grant.display_name || grant.email }}</span>
                      <span class="grant-email" v-if="grant.display_name">{{ grant.email }}</span>
                    </div>
                  </div>
                  <Button
                    icon="pi pi-refresh"
                    severity="success"
                    text
                    rounded
                    title="Разблокировать доступ"
                    @click="unbanUser(grant.user_id)"
                    :loading="unbanningUserId === grant.user_id"
                  />
                </li>
              </ul>
            </div>
          </div>
        </div>
      </section>
    </div>
  </Dialog>
</template>

<script>
import Dialog from 'primevue/dialog';
import InputText from 'primevue/inputtext';
import Button from 'primevue/button';
import Message from 'primevue/message';
import Tag from 'primevue/tag';
import { sharesService } from '../services/index.js';

const emptyShare = (permission) => ({
  permission,
  active: false,
  created_at: null,
  expires_at: null,
  url: null,
});

export default {
  name: 'ShareDialog',
  components: { Dialog, InputText, Button, Message, Tag },
  props: {
    modelValue: { type: Boolean, required: true },
    diagramId: { type: String, default: null },
  },
  emits: ['update:modelValue'],
  data() {
    return {
      shares: {
        read: emptyShare('read'),
        edit: emptyShare('edit'),
      },
      grants: [],
      loadingGrants: false,
      kickingUserId: null,
      unbanningUserId: null,
      busyPermission: null,
      error: null,
      notice: null,
      sections: [
        {
          permission: 'read',
          title: 'Просмотр',
          description: 'Любой пользователь с этой ссылкой сможет открыть актуальную диаграмму без входа.',
        },
        {
          permission: 'edit',
          title: 'Редактирование',
          description: 'Пользователь с этой ссылкой сможет редактировать диаграмму после входа в аккаунт.',
        },
      ],
    };
  },
  computed: {
    visible: {
      get() {
        return this.modelValue;
      },
      set(value) {
        this.$emit('update:modelValue', value);
      },
    },
    activeGrants() {
      return this.grants.filter(item => !item.is_banned);
    },
    bannedGrants() {
      return this.grants.filter(item => item.is_banned);
    },
  },
  methods: {
    shareFor(permission) {
      return this.shares[permission] || emptyShare(permission);
    },
    isBusy(permission) {
      return this.busyPermission === permission;
    },
    mergeItems(items) {
      const next = {
        read: emptyShare('read'),
        edit: emptyShare('edit'),
      };
      for (const item of Array.isArray(items) ? items : []) {
        if (item?.permission === 'read' || item?.permission === 'edit') {
          next[item.permission] = { ...next[item.permission], ...item };
        }
      }
      this.shares = next;
    },
    async loadShares() {
      if (!this.diagramId) return;
      this.error = null;
      this.notice = null;
      try {
        const response = await sharesService.listOwnerShares(this.diagramId);
        this.mergeItems(response.items || []);
        if (this.shares.edit.active) {
          await this.loadGrants();
        } else {
          this.grants = [];
        }
      } catch (error) {
        this.error = error.message || 'Не удалось загрузить ссылки доступа';
      }
    },
    async loadGrants() {
      if (!this.diagramId) return;
      this.loadingGrants = true;
      try {
        const response = await sharesService.listGrants(this.diagramId);
        this.grants = response.items || [];
      } catch (error) {
        console.error('Failed to load grants:', error);
      } finally {
        this.loadingGrants = false;
      }
    },
    async kickUser(userId) {
      if (!this.diagramId) return;
      this.kickingUserId = userId;
      this.error = null;
      this.notice = null;
      try {
        await sharesService.revokeGrant(this.diagramId, userId);
        this.grants = this.grants.map(item =>
          item.user_id === userId ? { ...item, is_banned: true } : item
        );
        this.notice = 'Доступ соавтора успешно заблокирован.';
      } catch (error) {
        this.error = error.message || 'Не удалось заблокировать доступ';
      } finally {
        this.kickingUserId = null;
      }
    },
    async unbanUser(userId) {
      if (!this.diagramId) return;
      this.unbanningUserId = userId;
      this.error = null;
      this.notice = null;
      try {
        await sharesService.unbanGrant(this.diagramId, userId);
        this.grants = this.grants.map(item =>
          item.user_id === userId ? { ...item, is_banned: false } : item
        );
        this.notice = 'Доступ соавтора успешно восстановлен.';
      } catch (error) {
        this.error = error.message || 'Не удалось восстановить доступ';
      } finally {
        this.unbanningUserId = null;
      }
    },
    async createShare(permission) {
      if (!this.diagramId) return;
      this.busyPermission = permission;
      this.error = null;
      this.notice = null;
      try {
        const response = await sharesService.createOwnerShare(this.diagramId, permission);
        this.shares = {
          ...this.shares,
          [permission]: { ...emptyShare(permission), ...response, active: true },
        };
        this.notice = response.url ? 'Ссылка создана. Ее можно скопировать.' : 'Ссылка уже активна. Создайте новую, чтобы получить свежий URL.';
        if (permission === 'edit') {
          await this.loadGrants();
        }
      } catch (error) {
        this.error = error.message || 'Не удалось создать ссылку';
      } finally {
        this.busyPermission = null;
      }
    },
    async rotateShare(permission) {
      if (!this.diagramId) return;
      this.busyPermission = permission;
      this.error = null;
      this.notice = null;
      try {
        const response = await sharesService.rotateOwnerShare(this.diagramId, permission);
        this.shares = {
          ...this.shares,
          [permission]: { ...emptyShare(permission), ...response, active: true },
        };
        this.notice = 'Старая ссылка отозвана, новая ссылка создана.';
        if (permission === 'edit') {
          await this.loadGrants();
        }
      } catch (error) {
        this.error = error.message || 'Не удалось создать новую ссылку';
      } finally {
        this.busyPermission = null;
      }
    },
    async copyLink(permission) {
      const url = this.shareFor(permission).url;
      if (!url) return;
      try {
        await navigator.clipboard.writeText(url);
        this.notice = 'Ссылка скопирована';
      } catch {
        this.error = 'Не удалось скопировать ссылку автоматически';
      }
    },
  },
};
</script>

<style scoped>
.share-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.share-section {
  border: 1px solid var(--app-border, #dbe7ef);
  border-radius: 10px;
  padding: 0.85rem;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  background: var(--app-panel, #ffffff);
}

.share-section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
}

.share-section h3 {
  margin: 0 0 0.25rem;
  font-size: 1rem;
  color: var(--app-text, #0f172a);
}

.share-section p {
  margin: 0;
  color: var(--app-muted, #475569);
  line-height: 1.45;
}

.share-link-row {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}

.share-input {
  flex: 1;
}

.share-hint {
  padding: 0.65rem 0.75rem;
  border-radius: 8px;
  background: #fff7ed;
  color: #9a3412 !important;
  border: 1px solid #fed7aa;
}

.share-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
}

.share-grants-list {
  margin-top: 0.5rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--app-border, #dbe7ef);
}

.grants-list-title {
  margin: 0 0 0.5rem;
  font-size: 0.9rem;
  font-weight: 600;
  color: var(--app-text, #0f172a);
}

.grants-loading, .grants-empty {
  font-size: 0.85rem;
  color: var(--app-muted, #475569);
  padding: 0.5rem 0;
  text-align: center;
}

.grants-items {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.grant-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.4rem 0.6rem;
  background: var(--app-bg-0, #f8fafc);
  border: 1px solid var(--app-border, #dbe7ef);
  border-radius: 6px;
  transition: all 0.2s ease;
}

.grant-item:hover {
  background: var(--app-bg-1, #f1f5f9);
  border-color: var(--app-border-hover, #cbd5e1);
}

.grant-user-info {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}

.grant-avatar {
  color: var(--app-primary, #6366f1);
  font-size: 1.1rem;
}

.grant-details {
  display: flex;
  flex-direction: column;
}

.grant-name {
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--app-text, #0f172a);
}

.grant-email {
  font-size: 0.75rem;
  color: var(--app-muted, #475569);
}

.grants-sub-section {
  margin-bottom: 0.75rem;
}

.blacklist-section {
  margin-top: 1rem;
  border-top: 1px dashed var(--app-border, #cbd5e1);
  padding-top: 0.75rem;
}

.blacklist-title {
  color: #ef4444 !important;
}

.banned-avatar {
  color: #ef4444 !important;
}

.banned-name {
  text-decoration: line-through;
  color: #64748b !important;
}
</style>
