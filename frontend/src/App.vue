<template>
  <div class="app-shell">
    <aside class="app-side">
      <h1 class="app-title">测绘外业记录</h1>
      <nav class="nav-list">
        <a
          v-for="item in navItems"
          :key="item.path"
          :href="item.path"
          :class="['nav-item', { active: path === item.path }]"
          @click.prevent="navigate(item.path)"
        >
          {{ item.label }}
        </a>
      </nav>
    </aside>
    <main class="app-main">
      <header class="app-head">
        <span class="head-desc">登记测区控制点与观测手簿，管理仪器台账与坐标转换，生成测绘成果报告。</span>
      </header>
      <component :is="view.component" :key="path" v-bind="view.props" />
    </main>
  </div>
</template>

<script setup lang="ts">
import { useRouter } from '@/router'

const navItems = [{ label: "运营概览", path: "/" }, { label: "测区登记", path: "/zone" }, { label: "控制点记", path: "/control" }, { label: "水准观测", path: "/leveling" }, { label: "导线记录", path: "/traverse" }, { label: "碎部点记", path: "/detail" }, { label: "外业草图", path: "/sketch" }, { label: "卫星定位", path: "/gnss" }, { label: "实地拍照", path: "/photo" }, { label: "仪器台账", path: "/instrument" }, { label: "标石记录", path: "/monument" }, { label: "坐标转换", path: "/transform" }, { label: "界址记录", path: "/boundary" }, { label: "内业审查", path: "/review" }, { label: "测绘报告", path: "/report" }, { label: "成果归档", path: "/archive" }, { label: "平差计算", path: "/calc" }, { label: "元数据录", path: "/metadata" }, { label: "外业交接", path: "/handover" }]
const { path, view, navigate } = useRouter()
</script>
