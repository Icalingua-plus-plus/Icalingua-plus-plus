import Vue from 'vue'
import axios from 'axios'
import ElementUI from 'element-ui'
import 'element-ui/lib/theme-chalk/index.css'
import App from './App.vue'
import { glassLens } from './utils/glassLens'
import router from './router'

Vue.use(require('vue-electron'))
Vue.config.productionTip = false

Vue.use(ElementUI)
Vue.directive('glass-lens', glassLens)

/* eslint-disable no-new */
new Vue({
    components: { App },
    router,
    template: '<App/>',
}).$mount('#app')
