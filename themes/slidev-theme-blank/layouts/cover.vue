<template>
  <div class="slidev-layout fastppt-layout-cover">
    <div class="fastppt-layout-cover-content"><slot /></div>
    <div class="fastppt-layout-cover-title"><slot name="title" /></div>
    <div class="fastppt-layout-cover-subtitle"><slot name="subtitle" /></div>
  </div>
</template>

<style scoped>
.fastppt-layout-cover { display: flex; align-items: end; }
.fastppt-layout-cover-content { max-width: 76%; }
.fastppt-layout-cover :deep(h1) { font-size: calc(var(--fastppt-design-heading-size) * 1.5); margin: 0; }


</style>
