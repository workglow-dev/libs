# Changelog

## 0.6.23

_No changes in this package._

## 0.6.22

_No changes in this package._

## 0.6.21

### Chores

- release 0.6.20 for 51 packages

## 0.6.20

_No changes in this package._

## 0.6.19

_No changes in this package._

## 0.6.18

_No changes in this package._

## 0.6.17

_No changes in this package._

## 0.6.16

_No changes in this package._

## 0.6.15

_No changes in this package._

## 0.6.14

_No changes in this package._

## 0.6.13

_No changes in this package._

## 0.6.12

_No changes in this package._

## 0.6.11

_No changes in this package._

## 0.6.10

_No changes in this package._

## 0.6.9

_No changes in this package._

## 0.6.8

### Bug Fixes

#### a2ui

- screen agent regexes with the repo's own shape check

## 0.6.7

### Features

- enhance command line argument handling for multi-line values

### Bug Fixes

- format

## 0.6.6

_No changes in this package._

## 0.6.5

_No changes in this package._

## 0.6.4

_No changes in this package._

## 0.6.3

### Refactors

#### a2ui

- build entries flat into dist, as every other package does

## 0.6.2

### Features

#### a2ui

- resolve bindings, and refuse a function the catalog omits
- add the @workglow/a2ui workspace

### Bug Fixes

#### a2ui

- let the empty pointer name the root, as everything else already does
- stop a resolved bag being re-prototyped, and refuse what the fold would throw on
- close the holes a review found, including two real ones
- check an email without a regex that backtracks
- never render a bound object as [object Object]
- carry the catalog's defaults, so a renderer cannot invent its own
