<script setup lang="ts">
withDefaults(defineProps<{ href: string; variant?: 'primary' | 'secondary' | 'quiet' }>(), { variant: 'secondary' })
const variants = {
  primary: 'fastui-button--primary',
  secondary: 'fastui-button--secondary',
  quiet: 'fastui-button--quiet',
}
</script>

<template>
  <!-- eslint-disable-next-line components/no-native-elements -- This shared navigation control renders a native link with FastUI button styles. -->
  <a :href="href" class="fastui-button fastui-button--sm" :class="variants[variant]"><slot /></a>
</template>
