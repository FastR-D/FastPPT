<template>
  <div class="slidev-layout fastppt-layout-blank">
    <slot />
    <slot name="canvas" />
  </div>
</template>

<style scoped>
.fastppt-layout-blank { position: relative; display: block; padding: var(--blank-padding, var(--fastppt-design-margin)); text-align: left; }
</style>
