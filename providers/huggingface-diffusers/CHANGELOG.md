# Changelog

## 0.6.23

### Bug Fixes

#### huggingface-diffusers

- keep cache state right across removal, reconfiguration and failed reads

## 0.6.22

### Features

#### huggingface-diffusers

- keep model files on disk on Node and Bun
- add Diffusers.js provider with pipeline load and unload

### Bug Fixes

#### huggingface-diffusers

- label a load read from the weight cache as loading
- let bundlers resolve the SDK import

### Chores

#### huggingface-diffusers

- move onto the 0.6.21 version line
