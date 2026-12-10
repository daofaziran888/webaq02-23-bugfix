import { computed, ref } from 'vue'

import Overview from '@/views/Overview.vue'
import WorkbenchView from '@/views/WorkbenchView.vue'

/**
 * 极简路由：只有「运营概览」和「/:moduleKey」两个页面。
 * 用 history.pushState 保留深链接与刷新，避免为两个页面引入完整路由库。
 */
export type RouteState = {
  path: string
  params: Record<string, string>
}

function normalize(path: string): string {
  if (!path || path === '/') return '/'
  return path.startsWith('/') ? path : `/${path}`
}

function parse(path: string): RouteState {
  const clean = normalize(path)
  if (clean === '/') return { path: '/', params: {} }
  const segments = clean.split('/')
  return { path: `/${segments[1]}`, params: { moduleKey: segments[1] } }
}

const current = ref<RouteState>(parse(typeof window !== 'undefined' ? window.location.pathname : '/'))

function commit(path: string): void {
  const next = parse(path)
  current.value = next
}

export function navigate(path: string, replace = false): void {
  const target = normalize(path)
  if (typeof window === 'undefined') {
    commit(target)
    return
  }
  if (replace) window.history.replaceState({}, '', target)
  else window.history.pushState({}, '', target)
  commit(target)
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => commit(window.location.pathname))
}

export function useRouter() {
  const path = computed(() => current.value.path)
  const view = computed(() => {
    const params = current.value.params
    if (current.value.path === '/') return { component: Overview, props: {} as Record<string, unknown> }
    return { component: WorkbenchView, props: { moduleKey: params.moduleKey ?? '' } }
  })
  return { path, view, navigate, current }
}

export default { navigate, useRouter, current }
