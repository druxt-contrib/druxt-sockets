<template>
  <div>
    <h1>Druxt sockets example</h1>
    <DruxtPresence />

    <h2>A component</h2>
    <DruxtSockets channel="echo:example">
      <template #default="{ messages, people, send }">
        <span class="echo-people">{{ people.length }}</span>
        <button type="button" @click="send('shout', { text: 'hello' })">
          Shout
        </button>
        <output class="echo-component">
          {{ (messages.shout || {}).text }}
        </output>
      </template>
    </DruxtSockets>

    <h2>A directive</h2>
    <section
      v-druxt-sockets="'echo:example'"
      class="echo-directive"
      @druxt-sockets:submit="heard = $event.detail.text"
    >
      <form v-druxt-sockets:send.submit="'echo:example'">
        <input name="text" value="hi" aria-label="Text" />
        <button>Send</button>
      </form>
      <output>{{ heard }}</output>
    </section>
  </div>
</template>

<script>
export default {
  data: () => ({ heard: '' }),
}
</script>
