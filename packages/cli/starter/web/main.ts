import('./view').catch(error => {
  document.querySelector('#app')!.textContent = 'Could not open the task list.'
  document.querySelector('[role=alert]')!.textContent = String(error)
})
