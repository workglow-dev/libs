# Changelog

## 0.6.23

_No changes in this package._

## 0.6.22

_No changes in this package._

## 0.6.21

### Chores

- update deps
- release 0.6.20 for 51 packages
- update deps

### Updated Dependencies

- `vite`: ^8.4.5

## 0.6.20

### Chores

- update deps

### Updated Dependencies

- `vite`: ^8.4.4

## 0.6.19

_No changes in this package._

## 0.6.18

_No changes in this package._

## 0.6.17

### Chores

- update dependencies and improve Gemini model handling

### Updated Dependencies

- `vite`: ^8.3.8

## 0.6.16

### Chores

- update deps

### Updated Dependencies

- `vite`: ^8.3.6

## 0.6.15

_No changes in this package._

## 0.6.14

### Features

#### webcontainer

- promote the sandbox core to the @workglow/webcontainer package

#### examples

- add webcontainer-agent, an AgentTask coding agent sandboxed in a WebContainer

### Bug Fixes

#### webcontainer-agent

- stop_servers also stops background starts still in flight
- serialize background server startups
- exact truncation flag, race-free server slots, tolerant tree refresh
- bound the page's file-tree walk like list_files
- report previews from shared tools, honour cancel during spawn
- keep preview servers alive across follow-up turns

### Chores

- update deps

#### webcontainer

- record the typecheck budget, drop the example's test script
